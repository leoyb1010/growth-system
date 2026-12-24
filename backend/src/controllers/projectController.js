const { markScoped, scopedWhere, requestScope } = require('../utils/scopeWhere');
const { sequelize, Project, ProjectCycleGoal, Department, ProjectUpdateLog, MonthlyTask, Achievement, ActionItem, RiskRegister, User } = require('../models');
const { writeTx } = require('../utils/writeTx'); // 写事务统一 IMMEDIATE（M3）
const { success, error } = require('../utils/response');
const { Op } = require('sequelize');
const moment = require('moment');
const { logAudit } = require('../services/auditLogService');
const { checkArchived, isArchived } = require('../services/archiveCheckService');
const { withProjectCycles, saveCycleGoal, cycleSnapshot, writePeriod, assertProjectWritable } = require('../services/projectCycleService');
const { isContinuous } = require('../utils/projectManagement');
const { inProjectPeriod, closureFields, periodAt } = require('../utils/projectPeriod');
const { createCompletionAchievement } = require('../services/projectCompletionService');
const { parseMemberIds, serializeMemberIds, memberLikeClauses, isMember } = require('../utils/projectMembers');

function getOperator(req) {
  return { id: req.user.id, name: req.user.name || req.user.username };
}

function appendAndCondition(where, condition) {
  const existingAnd = where[Op.and]
    ? (Array.isArray(where[Op.and]) ? where[Op.and] : [where[Op.and]])
    : [];
  where[Op.and] = [...existingAnd, condition];
}

/**
 * 按数据范围追加项目查询过滤条件。
 * 以 req.access / req.dataScope 为准，避免用 roleLevel 二次推断造成 supervisor(all-scope) 被当成 self 过滤。
 */
function applyProjectRoleFilter(where, req) {
  const { roleLevel, id, name } = req.user;
  const scopeType = req.dataScope?.type || req.access?.dataScopeType;
  const userId = req.dataScope?.userId || req.access?.userId || id;

  if (scopeType === 'all') return markScoped(where);
  if (scopeType === 'department') {
    // department: 已由 req.deptFilter 限制 dept_id
    return markScoped(where);
  }
  if (!scopeType && roleLevel <= 1) return markScoped(where); // 兼容未注入 access 的旧调用

  // self: 只能看自己负责或创建的项目
  // V4: 优先用 owner_user_id，过渡期兼容 owner_name
  const orConditions = [
    { owner_user_id: userId },
    { creator_id: userId },
    ...memberLikeClauses(userId), // 协作人（迁移 023）：专员要能看到、更新自己参与的项目
  ];
  if (name) orConditions.push({ owner_name: name }); // name 存在时才追加过渡兼容条件
  const roleCondition = { [Op.or]: orConditions };
  if (where[Op.or]) {
    const searchCondition = { [Op.or]: where[Op.or] };
    delete where[Op.or];
    appendAndCondition(where, searchCondition);
  }
  appendAndCondition(where, roleCondition);
  return markScoped(where);
}

// 按 ID 读取也走列表的部门与成员过滤。调用方继续执行具体操作的二次校验。
function scopedProject(req, id, include) {
  const where = req.deptFilter ? { id, dept_id: req.deptFilter } : { id };
  return Project.findOne({ where: applyProjectRoleFilter(where, req), include });
}

function missingProject(req, res, status = 400) {
  return req.deptFilter
    ? error(res, '项目不存在或无权访问', 403, 403)
    : error(res, '项目不存在', 1, status);
}

/**
 * 校验项目操作权限
 * admin: 任意
 * dept_manager: 本部门任意
 * dept_staff: 只能操作自己负责/创建的项目
 */
function canModifyProject(project, req) {
  const { roleLevel, id, name, dept_id } = req.user;
  if (roleLevel === 0) return true;
  if (roleLevel === 1) return project.dept_id === dept_id;
  // V4: 优先用 owner_user_id，过渡期兼容 owner_name
  return project.owner_user_id === id || project.creator_id === id || project.owner_name === name || isMember(project, id);
}

/**
 * 负责人 / 协作人规范化（2026-10-12）：
 * 表单此前只有负责人姓名文本，owner_user_id 缺省成「谁保存就是谁」，导致负责人姓名与关联账号错位
 * （#25 写的苏泽鸿、挂的刘姿婷），提醒按账号路由就会发错人。现在：
 *   · 传了 owner_user_id → 必须是在职账号，owner_name 跟随账号姓名；
 *   · 协作人只保留在职、非渠道账号，去掉负责人本人，最多 10 人，存紧凑 JSON。
 * 返回错误文案或 null。
 */
async function normalizeOwnerFields(payload) {
  const { User } = require('../models');
  if (payload.owner_user_id !== undefined && payload.owner_user_id !== null && payload.owner_user_id !== '') {
    const owner = await User.findOne({ where: { id: Number(payload.owner_user_id), status: 'active' }, attributes: ['id', 'name'], raw: true });
    if (!owner) return '负责人账号不存在或已停用';
    payload.owner_user_id = owner.id;
    payload.owner_name = owner.name;
  }
  if (payload.member_user_ids !== undefined) {
    const ids = parseMemberIds(payload.member_user_ids).filter((id) => id !== Number(payload.owner_user_id));
    const rows = ids.length ? await User.findAll({
      where: { id: { [Op.in]: ids }, status: 'active', role: { [Op.notIn]: ['cps_channel_user', 'cps_channel_viewer'] } },
      attributes: ['id'], raw: true,
    }) : [];
    const ok = new Set(rows.map((r) => r.id));
    payload.member_user_ids = serializeMemberIds(ids.filter((id) => ok.has(id)));
  }
  return null;
}

/** 输出给前端：协作人解析成数组，附姓名 */
async function withMemberNames(list) {
  const { User } = require('../models');
  const all = [...new Set(list.flatMap((d) => parseMemberIds(d.member_user_ids)))];
  const names = all.length ? new Map((await User.findAll({ where: { id: { [Op.in]: all } }, attributes: ['id', 'name'], raw: true })).map((u) => [u.id, u.name])) : new Map();
  for (const d of list) {
    const ids = parseMemberIds(d.member_user_ids);
    d.member_user_ids = ids;
    d.members = ids.map((id) => ({ id, name: names.get(id) || null }));
  }
  return list;
}

/**
 * 校验项目【只读】权限：与写权限分离。
 * canModifyProject 按 roleLevel 硬编码，supervisor(全量只读角色，roleLevel=2) 会被误挡——
 * 其数据范围是 all 但既非 owner 也非 creator，导致详情抽屉的更新日志/关联接口恒 403。
 * 读权限按数据范围判定：all 放行；department 校验本部门；其余退回 owner/creator 匹配。
 */
function canReadProject(project, req) {
  const scopeType = req.dataScope && req.dataScope.type;
  if (scopeType === 'all') return true;
  if (scopeType === 'department') return project.dept_id === req.user.dept_id;
  return canModifyProject(project, req);
}

/**
 * 进展日志追加（quick-update 专用，纯函数便于测试）。
 * 契约：调用方只传**新增文本**，这里负责挂 [MM/DD] 标记——
 *   · 今天首条：新起一段追加到最前；
 *   · 同日多次：往今天的段落里追加（用「；」续接），绝不整段替换——
 *     替换会把当天早前保存的记录静默丢掉（2026-08-29 审计 S-1 的连带修复）。
 */
function appendDailyProgress(existing, newInput, today) {
  const prev = existing || '';
  const newText = String(newInput).trim();
  if (!prev.includes(`[${today}]`)) {
    return `[${today}] ${newText}\n${prev}`;
  }
  const regex = new RegExp(`\\[${today}\\][\\s\\S]*?(?=\\[\\d{2}/\\d{2}\\]|$)`, 'g');
  return prev.replace(regex, (seg) => {
    const trimmed = seg.replace(/\s+$/, '');
    const tail = seg.slice(trimmed.length); // 保留段落间原有的换行分隔
    return `${trimmed}；${newText}${tail}`;
  });
}

/**
 * 获取重点工作列表
 * GET /api/projects?quarter=Q1&status=进行中&dept_id=1
 */
async function getProjects(req, res) {
  try {
    const { quarter, year, status, dept_id, search, sort } = req.query;
    const where = {};

    if (!quarter && year) where.year = Number(year);
    if (status) where.status = status;
    if (dept_id && req.deptFilter && parseInt(dept_id) !== req.deptFilter) {
      return error(res, '无权查看其他部门数据', 403, 403);
    }
    if (req.deptFilter) where.dept_id = req.deptFilter;
    else if (dept_id) where.dept_id = parseInt(dept_id);
    if (search) {
      // SQLite 默认 LIKE 无 ESCAPE 子句，`\%` 转义会变字面反斜杠导致含 % / _ 的关键词搜不到；
      // 直接用通配语义，关键词仍参数化传入无注入风险。
      const kw = String(search);
      where[Op.or] = [
        { name: { [Op.like]: `%${kw}%` } },
        { owner_name: { [Op.like]: `%${kw}%` } }
      ];
    }

    // 按角色过滤
    applyProjectRoleFilter(where, req);

    const order = sort === 'priority'
      ? [['status', 'ASC'], ['progress_pct', 'ASC'], ['updated_at', 'DESC']]
      : [['updated_at', 'DESC']];

    const projects = await Project.findAll({
      where: quarter ? inProjectPeriod(where, quarter, year) : where,
      include: [{ model: Department, attributes: ['id', 'name'] }],
      order
    });

    const nowForTP = new Date();
    const decorated = await withProjectCycles(projects, { quarter, year, now: nowForTP });
    const result = decorated.map(data => {
      data.carried_over = Boolean(quarter && (data.quarter !== quarter || data.year !== Number(year || new Date().getFullYear())));
      // Parent due_date is historical metadata for continuous operations.
      const due = isContinuous(data) ? data.action_due_date : data.due_date;
      const daysUntil = due ? moment(due).diff(moment().startOf('day'), 'days') : null;
      data.is_due_soon = data.status !== '完成' && daysUntil != null && daysUntil >= 0 && daysUntil <= 7;
      data.days_until_due = daysUntil;
      data.days_since_update = data.updated_at ? moment().diff(moment(data.updated_at), 'days') : null;
      return data;
    });

    // 管理优先级排序：风险 > 临期 > 低进度 > 其他
    if (sort === 'priority') {
      result.sort((a, b) => {
        const getPriority = (p) => {
          if (p.is_risk) return 0;
          if (p.is_due_soon) return 1;
          if (p.severe_warning) return 2;
          return 3;
        };
        return getPriority(a) - getPriority(b);
      });
    }

    success(res, await withMemberNames(result));
  } catch (err) {
    console.error('获取项目列表失败:', err);
    error(res, err.status === 400 ? err.message : '获取项目列表失败', 1, err.status || 500);
  }
}

/**
 * 创建重点工作
 * POST /api/projects
 */
async function createProject(req, res) {
  try {
    const data = req.body;

    if (!data.dept_id || !data.type || !data.name || !data.owner_name || !data.quarter) {
      return error(res, '部门、项目类型、项目名称、负责人和季度不能为空', 1, 400);
    }

    if (req.deptFilter && req.deptFilter !== parseInt(data.dept_id)) {
      return error(res, '无权为其他部门创建数据', 403, 403);
    }

    // dept_staff 不能创建项目
    if (req.user.roleLevel === 2) {
      return error(res, '无权创建项目', 403, 403);
    }

    // 归档锁（2026-09-02 审计 M-8）：此前只有 update/delete 查归档，create 不查 ——
    // 归档意味着这个季度封账了，还能往里建新项目就等于封了个寂寞。
    // 年份缺省与模型/列表口径一致：漏传 year 按当前年。
    const createBlocked = await checkArchived(
      'projects', data.quarter, data.year || new Date().getFullYear(), error, res,
    );
    if (createBlocked) return;

    // 字段白名单
    const allowedFields = ['dept_id', 'type', 'name', 'owner_name', 'owner_user_id', 'goal', 'weekly_progress', 'next_week_focus', 'progress_pct', 'status', 'risk_desc', 'due_date', 'quarter', 'year', 'priority', 'next_action', 'action_owner_user_id', 'action_due_date', 'decision_needed', 'decision_owner_user_id', 'block_reason', 'member_user_ids', 'management_mode'];
    const payload = {};
    allowedFields.forEach(f => { if (data[f] !== undefined) payload[f] = data[f]; });
    const ownerErr = await normalizeOwnerFields(payload);
    if (ownerErr) return error(res, ownerErr, 1, 400);

    if (payload.progress_pct !== undefined) {
      payload.progress_pct = Math.max(0, Math.min(100, Number(payload.progress_pct) || 0));
    }

    payload.management_mode = payload.management_mode || 'continuous';
    if (!['continuous', 'delivery'].includes(payload.management_mode)) return error(res, '项目管理模式无效', 1, 400);
    if (isContinuous(payload)) delete payload.progress_pct;
    payload.creator_id = req.user?.id || null;
    payload.updater_id = req.user?.id || null;

    const project = await writeTx(async transaction => {
      const created = await Project.create(payload, { transaction });
      await saveCycleGoal(created, data.cycle_goal, { transaction, operator: getOperator(req) });
      if (data.weekly_progress || data.cycle_goal) await require('../services/projectUpdateLogService').logProjectEdit({}, created.toJSON(), { userId: req.user?.id || null, transaction, force: true, cycleGoalSnapshot: await cycleSnapshot(created, writePeriod(data, created), transaction) });
      await logAudit('projects', created.id, 'create', getOperator(req), null, created.toJSON(), { transaction });
      await syncProjectData(created, {
        sync_to_monthly: data.sync_to_monthly,
        sync_to_achievement: data.sync_to_achievement,
        syncSource: payload.weekly_progress || payload.goal,
        updaterId: req.user?.id || null,
        transaction,
      });
      return created;
    });

    success(res, (await withProjectCycles([project], req.body.cycle_goal || req.body.goal_period || {}))[0], '项目创建成功');
  } catch (err) {
    console.error('创建项目失败:', err);
    error(res, err.status === 400 ? err.message : '创建项目失败', 1, err.status || 500);
  }
}

/**
 * 更新重点工作
 * PUT /api/projects/:id
 */
async function updateProject(req, res) {
  try {
    const { id } = req.params;
    const project = await scopedProject(req, id);

    if (!project) return missingProject(req, res);

    if (req.deptFilter && req.deptFilter !== project.dept_id) {
      return error(res, '无权修改其他部门数据', 403, 403);
    }

    if (!canModifyProject(project, req)) {
      return error(res, '无权修改此项目', 403, 403);
    }

    await assertProjectWritable(project, req.body);

    // 字段白名单，禁止任意字段直传
    const allowedFields = ['dept_id', 'type', 'name', 'owner_name', 'owner_user_id', 'goal', 'weekly_progress', 'next_week_focus', 'progress_pct', 'status', 'risk_desc', 'due_date', 'quarter', 'year', 'priority', 'next_action', 'action_owner_user_id', 'action_due_date', 'decision_needed', 'decision_owner_user_id', 'block_reason', 'member_user_ids', 'management_mode'];
    const updateData = {};
    allowedFields.forEach(f => {
      if (req.body[f] !== undefined) updateData[f] = req.body[f];
    });
    const ownerErr = await normalizeOwnerFields(updateData);
    if (ownerErr) return error(res, ownerErr, 1, 400);
    updateData.updater_id = req.user?.id || null;

    // 校验新 dept_id 是否在权限范围内（防止跨部门转移）
    if (updateData.dept_id !== undefined && req.deptFilter && parseInt(updateData.dept_id) !== req.deptFilter) {
      return error(res, '无权将数据转移到其他部门', 403, 403);
    }

    if (isContinuous({ ...project.toJSON(), ...updateData })) delete updateData.progress_pct;
    if (updateData.progress_pct !== undefined) {
      updateData.progress_pct = Math.max(0, Math.min(100, Number(updateData.progress_pct) || 0));
    }

    const providedUpdatedAt = req.body.updated_at;
    if (!providedUpdatedAt) {
      return error(res, '缺少 updated_at 参数，无法验证数据版本', 400, 400);
    }

    const oldValues = project.toJSON();
    updateData.updated_at = new Date(Math.max(Date.now(), new Date(project.updated_at).getTime() + 1));
    Object.assign(updateData, closureFields(project, updateData, req.user?.id));
    // 项目、审计、月度/成果同步、成果草稿是一次保存：任何一步失败都整体回滚，
    // 否则会留下「项目已改、审计或同步缺一半」的状态，乐观锁也挡不住下一次覆盖。
    const t = await writeTx();
    try {
      const [affectedRows] = await Project.update(updateData, {
        where: { id: project.id, updated_at: providedUpdatedAt },
        individualHooks: false,
        silent: true, // explicit monotonic updated_at remains the optimistic-lock token
        transaction: t,
      });
      if (affectedRows === 0) {
        await t.rollback();
        return error(res, '数据已被他人修改，请刷新页面后重试', 409, 409);
      }
      await assertProjectWritable(project, req.body, t);
      // 刷新实例以获取更新后的值
      await project.reload({ transaction: t, systemBypass: '事务内刷新刚通过项目鉴权及乐观锁更新的记录' });
      await saveCycleGoal(project, req.body.cycle_goal, { transaction: t, operator: getOperator(req) });
      await logAudit('projects', project.id, 'update', getOperator(req), oldValues, project.toJSON(), { transaction: t });
      // 编辑保存同样记进展日志（2026-10：此前只有快速更新写，9/11 后的历史断档）；内容字段没变不记
      await require('../services/projectUpdateLogService').logProjectEdit(oldValues, project.toJSON(), { userId: req.user?.id || null, transaction: t, force: !!req.body.cycle_goal, cycleGoalSnapshot: await cycleSnapshot(project, writePeriod(req.body, project), t) });

      // 同步选项：同步到月度任务和季度成果
      await syncProjectData(project, {
        sync_to_monthly: req.body.sync_to_monthly,
        sync_to_achievement: req.body.sync_to_achievement,
        syncSource: updateData.weekly_progress || updateData.goal || project.weekly_progress || project.goal,
        updaterId: req.user?.id || null,
        transaction: t,
      });

      // 项目完成时自动生成成果草稿
      if (updateData.status === '完成' && oldValues.status !== '完成') {
        await createCompletionAchievement(project, req, t);
      }
      await t.commit();
    } catch (err) {
      await t.rollback().catch(() => {});
      throw err;
    }

    success(res, (await withProjectCycles([project], req.body.cycle_goal || req.body.goal_period || {}))[0], '项目更新成功');
  } catch (err) {
    console.error('更新项目失败:', err);
    error(res, err.status === 400 ? err.message : '更新项目失败', 1, err.status || 500);
  }
}


/**
 * 删除重点工作
 * DELETE /api/projects/:id
 */
async function deleteProject(req, res) {
  try {
    const { id } = req.params;
    const project = await scopedProject(req, id);

    if (!project) return missingProject(req, res);

    if (req.deptFilter && req.deptFilter !== project.dept_id) {
      return error(res, '无权删除其他部门数据', 403, 403);
    }

    // dept_staff 不能删除项目；dept_manager 只能删本部门
    if (req.user.roleLevel === 2) {
      return error(res, '无权删除项目', 403, 403);
    }

    const isBlocked = await checkArchived('projects', project.quarter, project.year, error, res);
    if (isBlocked) return;

    const oldValues = project.toJSON();
    // 级联软删：项目删除时同步软删其名下活跃的月度任务/成果，否则孤儿子记录仍会计入统计。
    await writeTx(async (t) => {
      await MonthlyTask.destroy({ where: { project_id: id }, transaction: t });
      await Achievement.destroy({ where: { project_id: id }, transaction: t });
      await project.destroy({ transaction: t });
    });
    await logAudit('projects', id, 'delete', getOperator(req), oldValues, null);
    success(res, null, '项目删除成功');
  } catch (err) {
    console.error('删除项目失败:', err);
    error(res, '删除项目失败', 1, 500);
  }
}

/**
 * 获取仪表盘项目统计
 * GET /api/projects/dashboard
 */
async function getProjectStats(req, res) {
  try {
    const { quarter, year } = req.query;
    const where = !quarter && year ? { year: Number(year) } : {};
    if (req.deptFilter) where.dept_id = req.deptFilter;
    applyProjectRoleFilter(where, req);

    const projects = await withProjectCycles(await Project.findAll({ where: quarter ? inProjectPeriod(where, quarter, year) : where }), { quarter, year });

    const stats = {
      total: projects.length,
      not_started: projects.filter(p => p.status === '未启动').length,
      in_progress: projects.filter(p => p.status === '进行中').length,
      cooperating: projects.filter(p => p.status === '合作中').length,
      risk: projects.filter(p => p.status === '风险' || p.status === '阻塞中' || (isContinuous(p) && p.operating_status === '需关注')).length,
      completed: projects.filter(p => p.status === '完成').length,
      operating_counts: Object.fromEntries(['正常运营', '需关注', '阻塞中', '待评估', '已结束'].map(status => [status, projects.filter(p => isContinuous(p) && p.operating_status === status).length])),
      risk_list: projects
        .filter(p => p.status === '风险' || p.status === '阻塞中' || (isContinuous(p) && p.operating_status === '需关注'))
        .map(p => ({ id: p.id, name: p.name, owner_name: p.owner_name, risk_desc: p.risk_desc || p.block_reason || p.operating_status_reason })),
      due_soon: projects
        .filter(p => {
          const due = isContinuous(p) ? p.action_due_date : p.due_date;
          if (!due) return false;
          const days = moment(due).diff(moment().startOf('day'), 'days');
          return days >= 0 && days <= 7 && p.status !== '完成';
        })
        .map(p => ({
          id: p.id,
          name: p.name,
          owner_name: p.owner_name,
          due_date: isContinuous(p) ? p.action_due_date : p.due_date,
          days_until: moment(isContinuous(p) ? p.action_due_date : p.due_date).diff(moment().startOf('day'), 'days')
        }))
        .sort((a, b) => a.days_until - b.days_until)
    };

    success(res, stats);
  } catch (err) {
    console.error('获取项目统计失败:', err);
    error(res, err.status === 400 ? err.message : '获取项目统计失败', 1, err.status || 500);
  }
}

/**
 * 获取超N天未更新的项目
 * GET /api/projects/stale?days=3
 */
async function getStaleProjects(req, res) {
  try {
    const days = parseInt(req.query.days) || 3;
    const staleDate = moment().subtract(days, 'days').toDate();
    const where = {
      updated_at: { [Op.lt]: staleDate },
      status: { [Op.ne]: '完成' }
    };
    if (req.deptFilter) where.dept_id = req.deptFilter;
    applyProjectRoleFilter(where, req);

    const projects = await Project.findAll({
      where: inProjectPeriod(where, req.query.quarter || periodAt().quarter, req.query.year || periodAt().year),
      include: [{ model: Department, attributes: ['name'] }],
      order: [['updated_at', 'ASC']]
    });

    success(res, (await withProjectCycles(projects, req.query)).map(p => ({
      ...p,
      days_since_update: moment().diff(moment(p.updated_at), 'days')
    })));
  } catch (err) {
    console.error('获取待更新项目失败:', err);
    error(res, '获取待更新项目失败', 1, 500);
  }
}

/**
 * 快速更新项目（仅更新进度/状态/进展）
 * PUT /api/projects/:id/quick-update
 */
async function quickUpdateProject(req, res) {
  try {
    const { id } = req.params;
    const project = await scopedProject(req, id);

    if (!project) return missingProject(req, res);

    if (req.deptFilter && req.deptFilter !== project.dept_id) {
      return error(res, '无权修改其他部门数据', 403, 403);
    }

    if (!canModifyProject(project, req)) {
      return error(res, '无权更新此项目', 403, 403);
    }

    await assertProjectWritable(project, req.body);

    const allowedFields = ['progress_pct', 'status', 'weekly_progress', 'next_week_focus', 'risk_desc', 'next_action', 'action_due_date', 'block_reason'];
    const updateData = {};
    allowedFields.forEach(f => {
      if (req.body[f] !== undefined) updateData[f] = req.body[f];
    });

    // weekly_progress 追加模式：前端只提交新增文本（不预填历史），这里负责挂日期标记。
    if (updateData.weekly_progress) {
      updateData.weekly_progress = appendDailyProgress(
        project.weekly_progress, updateData.weekly_progress, moment().format('MM/DD'));
    }

    updateData.updater_id = req.user?.id || null;

    if (isContinuous({ ...project.toJSON(), ...updateData })) delete updateData.progress_pct;
    if (updateData.progress_pct !== undefined) {
      updateData.progress_pct = Math.max(0, Math.min(100, Number(updateData.progress_pct) || 0));
    }

    const providedUpdatedAt = req.body.updated_at;
    if (!providedUpdatedAt) {
      return error(res, '缺少 updated_at 参数，无法验证数据版本', 400, 400);
    }

    const oldValues = project.toJSON();
    updateData.updated_at = new Date(Math.max(Date.now(), new Date(project.updated_at).getTime() + 1));
    Object.assign(updateData, closureFields(project, updateData, req.user?.id));
    const t = await writeTx();
    try {
      await assertProjectWritable(project, req.body, t);
      // 乐观锁：防止并发更新覆盖 — 仅当 updated_at 未变时才写入
      const [affected] = await Project.update(updateData, {
        where: { id: project.id, updated_at: providedUpdatedAt },
        individualHooks: false,
        silent: true, // explicit monotonic updated_at remains the optimistic-lock token
        transaction: t,
      });
      if (affected === 0) {
        await t.rollback();
        return error(res, '数据已被他人修改，请刷新页面后重试', 409, 409);
      }
      await project.reload({ transaction: t, systemBypass: '事务内刷新刚通过项目鉴权及乐观锁更新的记录' });
      await saveCycleGoal(project, req.body.cycle_goal, { transaction: t, operator: getOperator(req) });

      // 写入项目每日更新日志（内容更新，非操作审计）
      await ProjectUpdateLog.create({
        project_id: project.id,
        update_date: moment().format('YYYY-MM-DD'),
        progress_content: updateData.weekly_progress || oldValues.weekly_progress || '',
        status: updateData.status || oldValues.status,
        progress_pct: updateData.progress_pct !== undefined ? updateData.progress_pct : oldValues.progress_pct,
        risk_desc: project.risk_desc || '',
        next_action: project.next_action || '',
        created_by: req.user?.id || null,
        management_mode: project.management_mode,
        cycle_goal_snapshot: await cycleSnapshot(project, writePeriod(req.body, project), t),
      }, { transaction: t });

      await logAudit('projects', project.id, 'update', getOperator(req), oldValues, project.toJSON(), { transaction: t });

      // 同步选项：同步到月度任务和季度成果
      await syncProjectData(project, {
        sync_to_monthly: req.body.sync_to_monthly,
        sync_to_achievement: req.body.sync_to_achievement,
        syncSource: updateData.weekly_progress || project.weekly_progress || project.goal,
        updaterId: req.user?.id || null,
        transaction: t,
      });
      if (updateData.status === '完成' && oldValues.status !== '完成') {
        await createCompletionAchievement(project, req, t);
      }
      await t.commit();
    } catch (err) {
      await t.rollback().catch(() => {});
      throw err;
    }

    success(res, (await withProjectCycles([project], req.body.cycle_goal || req.body.goal_period || {}))[0], '快速更新成功');
  } catch (err) {
    console.error('快速更新项目失败:', err);
    error(res, err.status === 400 ? err.message : '快速更新项目失败', 1, err.status || 500);
  }
}

/**
 * 获取项目更新日志（按日期追溯）
 * GET /api/projects/:id/update-logs
 */
async function getProjectUpdateLogs(req, res) {
  try {
    const { id } = req.params;
    const project = await scopedProject(req, id);
    if (!project) return missingProject(req, res);

    if (req.deptFilter && req.deptFilter !== project.dept_id) {
      return error(res, '无权查看其他部门数据', 403, 403);
    }

    if (!canReadProject(project, req)) {
      return error(res, '无权查看此项目日志', 403, 403);
    }

    const logs = await ProjectUpdateLog.findAll({
      where: { project_id: id },
      order: [['update_date', 'DESC'], ['created_at', 'DESC']]
    });

    success(res, logs);
  } catch (err) {
    console.error('获取项目更新日志失败:', err);
    error(res, '获取项目更新日志失败', 1, 500);
  }
}

/** Read all cycles without changing project identity or old update records. */
async function getProjectCycleGoals(req, res) {
  try {
    const project = await scopedProject(req, req.params.id);
    if (!project) return missingProject(req, res, 404);
    if ((req.deptFilter && req.deptFilter !== project.dept_id) || !canReadProject(project, req)) return error(res, '无权查看此项目目标', 403, 403);
    const goals = await ProjectCycleGoal.findAll({ where: { project_id: project.id }, order: [['year', 'DESC'], ['quarter', 'DESC']], raw: true });
    success(res, goals);
  } catch (err) { console.error('获取周期目标失败:', err); error(res, '获取周期目标失败', 1, 500); }
}

/**
 * 项目 360 视图：一个项目 + 其关联的动作项 / 风险 / 季度成果 / 月度任务 / 更新日志。
 * 用于「从项目一眼看到它的全部关联」，打通跨模块数据关联。
 * 鉴权与 getProjectUpdateLogs 完全一致（deptFilter + canReadProject 只读口径），不放大可见范围。
 * GET /api/projects/:id/relations
 */
async function getProjectRelations(req, res) {
  try {
    const { id } = req.params;
    const project = await scopedProject(req, id, [{ model: Department, attributes: ['id', 'name'] }]);
    if (!project) return missingProject(req, res);

    if (req.deptFilter && req.deptFilter !== project.dept_id) {
      return error(res, '无权查看其他部门数据', 403, 403);
    }
    if (!canReadProject(project, req)) {
      return error(res, '无权查看此项目', 403, 403);
    }

    // 行动项与风险没有 dept_id 列：看得到项目不代表看得到别人负责的行动项 / 风险，按各自的数据范围收窄
    const scope = requestScope(req);
    const scopeOf = async (resourceType) => {
      const s = { ...scope };
      if (s.type === 'department') {
        const users = await User.findAll({ where: { dept_id: s.deptId }, attributes: ['id'], raw: true });
        s.deptUserIds = users.map((u) => u.id);
        if (resourceType === 'risk_register') {
          const ps = await Project.findAll({ where: scopedWhere('project', scope), attributes: ['id'], raw: true });
          s.deptProjectIds = ps.map((p) => p.id);
        }
      }
      return scopedWhere(resourceType, s);
    };
    const [actionItems, risks, achievements, monthlyTasks, updateLogs] = await Promise.all([
      // ActionItem 通过 source_type='project' + source_id 关联项目（无 project_id 列）
      ActionItem.findAll({ where: { [Op.and]: [{ source_type: 'project', source_id: id }, await scopeOf('action_item')] }, order: [['created_at', 'DESC']] }),
      RiskRegister.findAll({ where: { [Op.and]: [{ project_id: id }, await scopeOf('risk_register')] }, order: [['created_at', 'DESC']] }),
      Achievement.findAll({ where: markScoped({ project_id: id }), order: [['created_at', 'DESC']] }),
      MonthlyTask.findAll({ where: markScoped({ project_id: id }), order: [['month', 'DESC']] }),
      ProjectUpdateLog.findAll({ where: { project_id: id }, order: [['update_date', 'DESC'], ['created_at', 'DESC']], limit: 50 }),
    ]);

    success(res, {
      project: (await withProjectCycles([project], req.query))[0],
      action_items: actionItems,
      risks,
      achievements,
      monthly_tasks: monthlyTasks,
      update_logs: updateLogs,
      counts: {
        action_items: actionItems.length,
        risks: risks.length,
        achievements: achievements.length,
        monthly_tasks: monthlyTasks.length,
        update_logs: updateLogs.length,
      },
    });
  } catch (err) {
    console.error('获取项目关联视图失败:', err);
    error(res, '获取项目关联视图失败', 1, 500);
  }
}

/**
 * 共享辅助：将项目进展同步到月度任务和季度成果
 * @param {Object} project - 项目实例
 * @param {Object} opts - { sync_to_monthly, sync_to_achievement, syncSource, updaterId }
 */
async function syncProjectData(project, opts = {}) {
  const { sync_to_monthly, sync_to_achievement, syncSource, updaterId, transaction } = opts;
  if (!sync_to_monthly && !sync_to_achievement) return;
  if (!syncSource) return;

  if (sync_to_monthly) {
    const currentMonth = moment().format('YYYY-MM');
    const currentPeriod = periodAt();
    if (await isArchived('monthly_tasks', currentPeriod.quarter, currentPeriod.year, { transaction })) {
      throw Object.assign(new Error('本月工作所属季度已归档，不可同步'), { status: 400 });
    }
    let monthlyTask = await MonthlyTask.findOne({
      where: markScoped({ project_id: project.id, month: currentMonth }),
      order: [['created_at', 'DESC']],
      transaction,
    });
    if (!monthlyTask) {
      monthlyTask = await MonthlyTask.create({
        dept_id: project.dept_id,
        project_id: project.id,
        month: currentMonth,
        owner_name: project.owner_name || '',
        category: project.type || '其他',
        task: project.name,
        goal: project.goal || '',
        actual_result: '',
        completion_rate: isContinuous(project) ? 0 : project.progress_pct || 0,
        status: project.status === '完成' ? '完成' : '进行中',
        quarter: currentPeriod.quarter,
        year: currentPeriod.year,
        creator_id: updaterId,
        updater_id: updaterId,
      }, { transaction });
      await logAudit('monthly_tasks', monthlyTask.id, 'create', getOperator({ user: { id: updaterId, name: '' } }), null, { note: '项目同步时自动创建月度任务' }, { transaction });
    }
    const syncContent = syncSource.replace(/\[\d{2}\/\d{2}\]\s*/g, '').trim();
    const existing = monthlyTask.actual_result || '';
    const newResult = existing
      ? `${existing}\n[同步${moment().format('M/D')}] ${syncContent}`
      : `[同步${moment().format('M/D')}] ${syncContent}`;
    await monthlyTask.update({ actual_result: newResult, ...(!isContinuous(project) ? { completion_rate: project.progress_pct || 0 } : {}), updater_id: updaterId }, { transaction });
  }

  if (sync_to_achievement) {
    const achievementPeriod = periodAt(project.status === '完成' && project.closed_at ? new Date(project.closed_at) : new Date());
    if (await isArchived('achievements', achievementPeriod.quarter, achievementPeriod.year, { transaction })) {
      throw Object.assign(new Error('成果所属季度已归档，不可同步'), { status: 400 });
    }
    let achievements = await Achievement.findAll({
      where: { project_id: project.id, ...achievementPeriod },
      order: [['created_at', 'DESC']],
      transaction,
      systemBypass: 'sync_to_achievement：已鉴权项目的成果联动查重',
    });
    if (achievements.length === 0) {
      const newAch = await Achievement.create({
        dept_id: project.dept_id,
        project_id: project.id,
        quarter: achievementPeriod.quarter,
        year: achievementPeriod.year,
        owner_name: project.owner_name || '',
        achievement_type: project.type || '其他',
        project_name: project.name,
        description: '',
        quantified_result: '',
        business_value: '',
        reusable_content: '',
        include_next_quarter: false,
        priority: project.priority || '中',
        achievement_status: '草稿',
        creator_id: updaterId,
        updater_id: updaterId,
      }, { transaction });
      await logAudit('achievements', newAch.id, 'create', getOperator({ user: { id: updaterId, name: '' } }), null, { note: '项目同步时自动创建成果草稿' }, { transaction });
      achievements = [newAch];
    }
    const syncContent = syncSource.replace(/\[\d{2}\/\d{2}\]\s*/g, '').trim();
    const achievement = achievements[0];
    const existing = achievement.description || '';
    const newDesc = existing
      ? `${existing}\n[同步${moment().format('M/D')}] ${syncContent}`
      : `[同步${moment().format('M/D')}] ${syncContent}`;
    await achievement.update({ description: newDesc, updater_id: updaterId }, { transaction });
  }
}

module.exports = {
  canReadProject,
  getProjects,
  createProject,
  updateProject,
  deleteProject,
  getProjectStats,
  getStaleProjects,
  quickUpdateProject,
  getProjectUpdateLogs,
  getProjectRelations,
  getProjectCycleGoals,
  canReadProject,
  __private: {
    applyProjectRoleFilter,
    appendDailyProgress,
  },
};
