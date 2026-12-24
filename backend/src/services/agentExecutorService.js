const { Op, Transaction } = require('sequelize');
const moment = require('moment');
const { sequelize, AgentOperationDraft, Project, ProjectUpdateLog, ActionItem, RiskRegister, AgentOperationEffect } = require('../models');
const { logAudit } = require('./auditLogService');
const { isArchived } = require('./archiveCheckService');
const { agentHasPermission } = require('./agentIdentityService');
const { isContinuous } = require('../utils/projectManagement');
const { assertProjectWritable, cycleSnapshot, writePeriod } = require('./projectCycleService');

const PROJECT_FIELDS = ['weekly_progress', 'risk_desc', 'next_action', 'block_reason'];

// operation_type → 真正需要的权限点。口径与 HTTP 侧完全一致：
//   ai/routes/aiRoutes.js:54-57 的 materialize-actions / materialize-risks 就是这么挂的，
//   routes/index.js 的 action_item / risk_register / project 写接口也是这三个权限点。
// Agent 是同一批写操作的另一个入口，不能只靠 agent.use 就放行（2026-09-02 审计 S-1）。
const OPERATION_PERMISSION = {
  'project.quick_update': 'project.quick_update',
  'action_item.create': 'action_item.create',
  'risk_register.create': 'risk_register.create',
};

const OPERATION_LABEL = {
  'project.quick_update': '更新项目进展',
  'action_item.create': '创建行动项',
  'risk_register.create': '记录风险台账',
};

/**
 * Agent 写操作的权限闸门。
 *
 * 放在 executeDraft 的最前面（早于状态/过期判定）：这是纯授权判定，没权限的账号连
 * 「草稿被标记为 expired」这种副作用都不该产生，更不能落 AgentOperationEffect / 审计流水。
 * 两条执行入口（inbound 的 execute_confirmed 直执 与 confirmDraft 二次确认）都汇聚到
 * executeDraft，所以只要守住这里就同时覆盖了两条路。
 *
 * 注意：project.quick_update 另有 canModifyProject，但那只判 roleLevel 与部门归属
 * （「这个项目是不是你能碰的」），不判「你这个角色有没有写权限」——supervisor 是只读角色，
 * 却因为 roleLevel 判定照样能过 canModifyProject，所以权限点这一道必须单独补。
 */
function assertOperationPermission(operationType, user) {
  const permission = OPERATION_PERMISSION[operationType];
  if (!permission) throw new Error('不支持的 Agent 操作');
  if (!agentHasPermission(user, permission)) {
    const err = new Error(`当前账号无「${OPERATION_LABEL[operationType]}」权限（需要 ${permission}），Agent 不能代为写入`);
    // 供控制器把状态码映射成 403（默认 400/500 会让调用方误以为是输入问题而反复重试）
    err.permissionDenied = true;
    throw err;
  }
}

function operatorFromUser(user) {
  return { id: user.id, name: user.name || user.username };
}

function canModifyProject(project, user) {
  const roleLevel = user.roleLevel;
  if (roleLevel === 0) return true;
  if (roleLevel === 1) return project.dept_id === user.dept_id;
  return !!user.dept_id && project.dept_id === user.dept_id &&
    (project.owner_user_id === user.id || project.creator_id === user.id || (user.name && project.owner_name === user.name)
      || require('../utils/projectMembers').isMember(project, user.id));
}

function appendTodayProgress(existing, incoming) {
  if (!incoming) return existing;
  const today = moment().format('MM/DD');
  const content = String(incoming).slice(0, 1000);
  if ((existing || '').includes(`[${today}]`)) {
    const regex = new RegExp(`\\[${today}\\][\\s\\S]*?(?=\\[\\d{2}/\\d{2}\\]|$)`, 'g');
    return (existing || '').replace(regex, `[${today}] ${content}`);
  }
  return `[${today}] ${content}\n${existing || ''}`;
}

const { closureFields } = require('../utils/projectPeriod');

function filterProjectPayload(payload, project) {
  const updateData = {};
  if (isContinuous(project) && payload.progress_pct !== undefined) throw new Error('持续运营项目不使用整体完成率，请记录实际结果、下一步或在项目台账更新周期目标');
  PROJECT_FIELDS.forEach(f => {
    if (payload[f] !== undefined && payload[f] !== null) updateData[f] = payload[f];
  });
  if (payload.progress_pct !== undefined) {
    updateData.progress_pct = Math.max(0, Math.min(100, Number(payload.progress_pct) || 0));
  }
  if (payload.status !== undefined) {
    updateData.status = payload.status;
  }
  if (updateData.weekly_progress) {
    updateData.weekly_progress = appendTodayProgress(project.weekly_progress || '', updateData.weekly_progress);
  }
  updateData.updater_id = payload.user_id || null;
  Object.assign(updateData, closureFields(project, updateData, payload.user_id));
  return updateData;
}

async function executeProjectQuickUpdate(draft, user, transaction) {
  const project = await Project.findByPk(draft.target_id, { transaction, lock: transaction.LOCK.UPDATE });
  if (!project) throw new Error('项目不存在');
  if (!canModifyProject(project, user)) throw new Error('无权更新此项目');

  await assertProjectWritable(project, {}, transaction);

  const oldValues = project.toJSON();
  const updateData = filterProjectPayload({ ...draft.payload, user_id: user.id }, project);
  const [affected] = await Project.update(updateData, {
    where: { id: project.id, updated_at: oldValues.updated_at },
    individualHooks: false, transaction,
  });
  if (affected === 0) throw new Error('数据已被他人修改，请重新生成草稿');
  await project.reload({ transaction });

  await ProjectUpdateLog.create({
    project_id: project.id,
    update_date: moment().format('YYYY-MM-DD'),
    progress_content: draft.payload.weekly_progress || oldValues.weekly_progress || '',
    status: draft.payload.status || oldValues.status,
    progress_pct: draft.payload.progress_pct !== undefined ? draft.payload.progress_pct : oldValues.progress_pct,
    risk_desc: draft.payload.risk_desc !== undefined ? draft.payload.risk_desc : oldValues.risk_desc || '',
    next_action: draft.payload.next_action || '',
    created_by: user.id,
    management_mode: project.management_mode,
    cycle_goal_snapshot: await cycleSnapshot(project, writePeriod({}, project), transaction),
  }, { transaction });

  await logAudit('projects', project.id, 'update', operatorFromUser(user), oldValues, project.toJSON(), { transaction });
  await AgentOperationEffect.create({
    draft_id: draft.id,
    table_name: 'projects',
    record_id: project.id,
    action: 'update',
    old_values: oldValues,
    new_values: project.toJSON(),
  }, { transaction });
  if (project.status === '完成' && oldValues.status !== '完成') {
    const { achievement, created } = await require('./projectCompletionService').createCompletionAchievement(project, { user }, transaction);
    if (created) await AgentOperationEffect.create({
      draft_id: draft.id, table_name: 'achievements', record_id: achievement.id,
      action: 'create', old_values: null, new_values: achievement.toJSON(),
    }, { transaction });
  }
  return project;
}

async function executeActionCreate(draft, user, transaction) {
  const payload = draft.payload || {};
  // 负责人必须读得到行动项（渠道账号 / 专项账号不能被指派）：与其它指派入口同一份判定
  const ownerId = payload.owner_id || user.id;
  const { findAssignableOwner } = require('../utils/recipientEligibility');
  if (!await findAssignableOwner(ownerId, 'action_item.read', transaction)) throw new Error('负责人没有行动项查看权限');
  const item = await ActionItem.create({
    title: String(payload.title || 'Agent 创建的行动项').slice(0, 200),
    description: payload.description ? String(payload.description).slice(0, 2000) : null,
    owner_id: ownerId,
    priority: ['low', 'medium', 'high', 'urgent'].includes(payload.priority) ? payload.priority : 'medium',
    status: 'pending',
    due_date: payload.due_date || null,
    source_type: 'agent',
    source_id: draft.id,
    created_by_ai: true,
    confirmed_by_user: true,
    created_by: user.id,
    updated_by: user.id,
  }, { transaction });
  await item.reload({ transaction });
  await logAudit('action_items', item.id, 'create', operatorFromUser(user), null, item.toJSON(), { transaction });
  await AgentOperationEffect.create({ draft_id: draft.id, table_name: 'action_items', record_id: item.id, action: 'create', old_values: null, new_values: item.toJSON() }, { transaction });
  return item;
}

async function executeRiskCreate(draft, user, transaction) {
  const payload = draft.payload || {};
  const ownerId = payload.owner_id || user.id;
  const { findAssignableOwner } = require('../utils/recipientEligibility');
  if (!await findAssignableOwner(ownerId, 'risk_register.read', transaction)) throw new Error('负责人没有风险台账查看权限');
  const projectId = draft.target_type === 'project' ? draft.target_id : (payload.project_id || null);

  // 关联项目要过归属校验，口径同 riskRegisterController.validateRiskPayloadScope：
  // 草稿可能来自公开 inbound 端点，target_id / payload.project_id 都是外部可控输入，
  // 不校验就能把风险记录挂到别的部门项目上。
  if (projectId) {
    const project = await Project.findByPk(projectId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!project) throw new Error('关联项目不存在');
    if (!canModifyProject(project, user)) throw new Error('无权关联此项目');
  }

  const risk = await RiskRegister.create({
    title: String(payload.title || 'Agent 记录的风险').slice(0, 200),
    description: payload.description ? String(payload.description).slice(0, 2000) : null,
    risk_level: ['low', 'medium', 'high', 'critical'].includes(payload.risk_level) ? payload.risk_level : 'medium',
    risk_type: payload.risk_type || null,
    impact: payload.impact || null,
    probability: ['low', 'medium', 'high'].includes(payload.probability) ? payload.probability : 'medium',
    mitigation_plan: payload.mitigation_plan || null,
    owner_id: ownerId,
    project_id: projectId,
    status: 'open',
    detected_by: 'agent',
    source_type: 'agent',
    source_id: draft.id,
    created_by: user.id,
    updated_by: user.id,
  }, { transaction });
  await risk.reload({ transaction });
  await logAudit('risk_register', risk.id, 'create', operatorFromUser(user), null, risk.toJSON(), { transaction });
  await AgentOperationEffect.create({ draft_id: draft.id, table_name: 'risk_register', record_id: risk.id, action: 'create', old_values: null, new_values: risk.toJSON() }, { transaction });
  return risk;
}

async function executeDraft(draft, user) {
  assertOperationPermission(draft.operation_type, user);
  if (Number(draft.user_id) !== Number(user.id) && user.roleLevel !== 0) throw new Error('无权执行此草稿');
  const result = await sequelize.transaction({ type: Transaction.TYPES.IMMEDIATE }, async transaction => {
    const [claimed] = await AgentOperationDraft.update({ status: 'executing' }, {
      where: { id: draft.id, status: 'pending', expires_at: { [Op.gt]: new Date() } }, transaction,
    });
    if (claimed !== 1) throw new Error('草稿状态不可执行或已过期，请重新输入');
    const current = await AgentOperationDraft.findByPk(draft.id, { transaction });
    assertOperationPermission(current.operation_type, user);
    let value;
    if (current.operation_type === 'project.quick_update') value = await executeProjectQuickUpdate(current, user, transaction);
    else if (current.operation_type === 'action_item.create') value = await executeActionCreate(current, user, transaction);
    else if (current.operation_type === 'risk_register.create') value = await executeRiskCreate(current, user, transaction);
    else throw new Error('不支持的 Agent 操作');
    await current.update({ status: 'executed', executed_at: new Date() }, { transaction });
    return value;
  });
  await draft.reload();
  return result;
}

module.exports = {
  executeDraft,
  canModifyProject,
  filterProjectPayload,
  assertOperationPermission,
  __private: { OPERATION_PERMISSION, OPERATION_LABEL },
};
