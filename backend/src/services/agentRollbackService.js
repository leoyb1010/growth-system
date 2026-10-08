const { Transaction } = require('sequelize');
const { isDeepStrictEqual } = require('node:util');
const { sequelize, AgentOperationDraft, Project, Achievement, ActionItem, RiskRegister, AgentOperationEffect } = require('../models');
const { logAudit } = require('./auditLogService');
const { assertOperationPermission, canModifyProject } = require('./agentExecutorService');
const { isArchived } = require('./archiveCheckService');

const RESTORE_PROJECT_FIELDS = ['progress_pct', 'status', 'weekly_progress', 'next_week_focus', 'risk_desc', 'next_action', 'block_reason', 'updater_id', 'closed_at', 'closed_by'];
const normalize = value => JSON.parse(JSON.stringify(value));

async function revertEffect(effect, user, transaction) {
  // This exported helper must not be a second, unguarded undo entry point.
  if (!transaction) throw new Error('撤销必须通过完整草稿事务执行');
  if (effect.reverted_at) throw new Error('该影响已撤销，不能重复撤销');
  const options = { transaction, lock: transaction.LOCK.UPDATE };
  let Model, permission;
  if (effect.table_name === 'projects' && effect.action === 'update') { Model = Project; permission = 'project.quick_update'; }
  else if (effect.table_name === 'achievements' && effect.action === 'create') { Model = Achievement; permission = 'project.quick_update'; }
  else if (effect.table_name === 'action_items' && effect.action === 'create') { Model = ActionItem; permission = 'action_item.create'; }
  else if (effect.table_name === 'risk_register' && effect.action === 'create') { Model = RiskRegister; permission = 'risk_register.create'; }
  else throw new Error('暂不支持撤销该类型操作');
  assertOperationPermission(permission, user);
  const record = await Model.findByPk(effect.record_id, options);
  if (!record) throw new Error('记录不存在，无法撤销');
  if (Model === Project) {
    if (!canModifyProject(record, user)) throw new Error('无权撤销此项目');
    if (await isArchived('projects', record.quarter, record.year, { transaction })) throw new Error('该季度已归档，禁止撤销');
  } else if (Model === Achievement) {
    const project = await Project.findByPk(record.project_id, options);
    if (!project || !canModifyProject(project, user)) throw new Error('无权撤销此项目的成果');
    if (await isArchived('projects', project.quarter, project.year, { transaction }) || await isArchived('achievements', record.quarter, record.year, { transaction })) throw new Error('季度已归档，禁止撤销');
  } else {
    if (user.roleLevel !== 0 && record.created_by !== user.id && record.owner_id !== user.id) throw new Error('无权撤销此记录');
    if (Model === RiskRegister && record.project_id) {
      const project = await Project.findByPk(record.project_id, options);
      if (!project || !canModifyProject(project, user)) throw new Error('无权撤销此项目的风险');
    }
  }
  const before = record.toJSON();
  // Full snapshot comparison also catches same-millisecond edits, ownership moves and ABA timestamps.
  // Legacy effects without a verifiable snapshot fail closed rather than guessing what to overwrite.
  if (!effect.new_values || !isDeepStrictEqual(normalize(before), normalize(effect.new_values))) {
    throw new Error('记录已被他人修改，不能撤销；请先核对当前内容');
  }
  let restore;
  if (Model === Project) {
    restore = {};
    RESTORE_PROJECT_FIELDS.forEach(field => { if (effect.old_values?.[field] !== undefined) restore[field] = effect.old_values[field]; });
  } else if (Model === ActionItem) restore = { status: 'cancelled', updated_by: user.id };
  else restore = { status: 'closed', updated_by: user.id, resolved_at: new Date() };
  const [claimed] = await AgentOperationEffect.update({ reverted_at: new Date(), reverted_by: user.id }, { where: { id: effect.id, reverted_at: null }, transaction });
  if (claimed !== 1) throw new Error('该影响已撤销，不能重复撤销');
  const where = { id: record.id, updated_at: before.updated_at };
  const updated = Model === Achievement
    ? await Model.destroy({ where, transaction })
    : (await Model.update(restore, { where, transaction }))[0];
  if (updated !== 1) throw new Error('记录已被他人修改，不能撤销');
  await record.reload({ transaction, paranoid: false });
  await logAudit(effect.table_name, record.id, Model === Project ? 'update' : 'delete', { id: user.id, name: user.name || user.username }, before, record.toJSON(), { transaction });
  return effect;
}

async function revertDraft(draft, user) {
  assertOperationPermission(draft.operation_type, user);
  if (Number(draft.user_id) !== Number(user.id) && user.roleLevel !== 0) throw new Error('无权撤销此草稿');
  const effects = await sequelize.transaction({ type: Transaction.TYPES.IMMEDIATE }, async transaction => {
    const [claimed] = await AgentOperationDraft.update({ status: 'reverting' }, { where: { id: draft.id, status: 'executed' }, transaction });
    if (claimed !== 1) throw new Error('草稿状态不可撤销');
    const current = await AgentOperationDraft.findByPk(draft.id, { transaction });
    assertOperationPermission(current.operation_type, user);
    const rows = await AgentOperationEffect.findAll({ where: { draft_id: draft.id }, transaction, lock: transaction.LOCK.UPDATE });
    if (!rows.length) throw new Error('没有可撤销的执行记录');
    for (const effect of rows) await revertEffect(effect, user, transaction);
    await current.update({ status: 'reverted' }, { transaction });
    return rows;
  });
  await draft.reload();
  return effects;
}

module.exports = { revertDraft, revertEffect };
