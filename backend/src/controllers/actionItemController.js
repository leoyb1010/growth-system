const { ActionItem, User, sequelize } = require('../models');
const { success, error } = require('../utils/response');
const { Op } = require('sequelize');
const { logAudit } = require('../services/auditLogService');
const { todayString } = require('../utils/businessDate');
const { scopedWhere, requestScope } = require('../utils/scopeWhere');

function getOperator(req) {
  return { id: req.user?.id, name: req.user?.name || req.user?.username };
}

// 数据范围：统一走 utils/scopeWhere（形态 B：无 dept_id 列，部门范围靠本部门 user id 集合）。
// 2026-10 M2：旧写法 `!scope → {}` 在 req.dataScope 缺失时等于不过滤；现在缺失即抛 scopeError → 403（失败关闭）。
async function actionItemScope(req) {
  const scope = requestScope(req);
  if (scope.type === 'department') {
    const users = await User.findAll({ where: { dept_id: scope.deptId }, attributes: ['id'], raw: true });
    scope.deptUserIds = users.map((u) => u.id);
  }
  return scope;
}

async function buildActionItemScopeWhere(req) {
  return scopedWhere('action_item', await actionItemScope(req));
}

async function canAccessActionItem(req, item) {
  const scope = await actionItemScope(req);
  if (scope.type === 'all') return true;
  const count = await ActionItem.count({ where: { id: item.id, ...scopedWhere('action_item', scope) } });
  return count > 0;
}

function scopeDenied(res, err) {
  return error(res, err.message || '数据范围配置异常，请联系管理员', 403, 403);
}

/**
 * GET /api/action-items — 支持 ?aggregate=true 返回统计口径
 */
async function list(req, res) {
  try {
    const { status, priority, owner_id, mine, overdue, source_type, source_id, page = 1, pageSize = 20, aggregate } = req.query;
    const where = {};
    if (status) where.status = status;
    // 按来源过滤：行动项挂在重点工作下面（source_type='project' + source_id=项目 id），
    // 项目详情面板要能只取自己这一条线的待办。纯增量，不传就是原来的全量行为。
    if (source_type) where.source_type = source_type;
    if (source_id) where.source_id = parseInt(source_id);
    if (priority) where.priority = priority;
    if (owner_id) where.owner_id = parseInt(owner_id);
    if (mine === 'true' && req.user?.id) where.owner_id = req.user.id;
    if (overdue === 'true') {
      where.due_date = { [Op.lt]: todayString() };
      where.status = { [Op.notIn]: ['done', 'cancelled'] };
    }

    Object.assign(where, await buildActionItemScopeWhere(req));

    // aggregate 模式：返回总量统计（不受分页影响）
    if (aggregate === 'true') {
      const rows = await ActionItem.findAll({ where, attributes: ['status', 'due_date'], raw: true });
      const today = todayString();
      return success(res, {
        aggregate: {
          total: rows.length,
          pending: rows.filter(r => r.status === 'pending').length,
          in_progress: rows.filter(r => r.status === 'in_progress').length,
          done: rows.filter(r => r.status === 'done').length,
          overdue: rows.filter(r => !['done', 'cancelled'].includes(r.status) && r.due_date && r.due_date < today).length
        }
      });
    }

    const limit = Math.min(Math.max(parseInt(pageSize), 1), 100);
    const offset = (Math.max(parseInt(page), 1) - 1) * limit;

    const { count, rows } = await ActionItem.findAndCountAll({
      where,
      include: [
        { model: User, as: 'Owner', attributes: ['id', 'name', 'username'] }
      ],
      order: [
        [sequelize.literal(`CASE priority WHEN 'urgent' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END`)],
        ['due_date', 'ASC'],
        ['created_at', 'DESC']
      ],
      limit,
      offset
    });

    success(res, { data: rows, pagination: { page: parseInt(page), pageSize: limit, total: count } });
  } catch (err) {
    if (err && err.scopeError) return scopeDenied(res, err);
    console.error('获取行动项失败:', err);
    error(res, '获取行动项失败', 1, 500);
  }
}

/**
 * 指派目标必须落在操作者的数据范围内。create 与 update 共用同一个闸门——
 * 只锁 create 不锁 update，等于先建给自己再改指派就能绕过（2026-08-29 审计 AC-N1）。
 * @returns {{msg: string, code: number}|null} 违规时返回错误，通过返回 null
 */
async function validateOwnerScope(req, owner_id, source) {
  const scope = req.dataScope;
  // 缺范围 = 失败关闭（M2）：旧写法 `!scope → null` 等于放行任意指派
  if (!scope || !scope.type) return { msg: '数据范围未初始化，已拒绝访问', biz: 403, http: 403 };
  if (!owner_id) return null;
  // 接收者必须自己读得到行动项（渠道账号 / 专项账号不能被指派）：与其它指派入口同一份判定
  const { findAssignableOwner } = require('../utils/recipientEligibility');
  const target = await findAssignableOwner(owner_id);
  if (!target) return { msg: '负责人不存在或没有行动项查看权限（渠道账号 / 专项账号不能被指派行动项）', biz: 1, http: 400 };
  if (!await require('../services/actionSourceService').canReadActionSource(target, source)) {
    return { msg: '负责人无权查看此行动项的来源', biz: 403, http: 403 };
  }
  if (scope.type === 'all') return null;
  if (scope.type === 'self' && Number(owner_id) !== Number(req.user?.id)) {
    return { msg: '无权指派给其他负责人', biz: 403, http: 403 };
  }
  if (scope.type === 'department' && Number(target.dept_id) !== Number(scope.deptId)) {
    return { msg: '无权指派给其他部门成员', biz: 403, http: 403 };
  }
  return null;
}

/**
 * POST /api/action-items
 */
async function create(req, res) {
  try {
    const { title, description, owner_id, priority, status, due_date, source_type, source_id, created_by_ai, confirmed_by_user } = req.body;

    if (!title || String(title).trim().length < 2) {
      return error(res, '行动项标题不能为空', 1, 400);
    }

    // owner_id 是客户端传的，必须按数据范围校验：路由虽然挂了 applyDataScope('action_item')，
    // 但 create 从来没读过 req.dataScope —— self 范围能指派给任何人，department 范围能指派到别的部门。
    // 读路径（:11-41 的 buildActionItemScopeWhere）是收窄的，写路径不能敞开。
    const ownerErr = await validateOwnerScope(req, owner_id, { source_type, source_id });
    if (ownerErr) return error(res, ownerErr.msg, ownerErr.biz, ownerErr.http);

    const operator = getOperator(req);
    const item = await ActionItem.create({
      title: title.trim(),
      description: description || null,
      owner_id: owner_id || null,
      priority: priority || 'medium',
      status: status || 'pending',
      due_date: due_date || null,
      source_type: source_type || 'manual',
      source_id: source_id || null,
      created_by_ai: !!created_by_ai,
      confirmed_by_user: confirmed_by_user === false ? false : true,
      created_by: operator.id,
      updated_by: operator.id
    });

    await logAudit('action_items', item.id, 'create', operator);

    const result = await ActionItem.findByPk(item.id, {
      include: [{ model: User, as: 'Owner', attributes: ['id', 'name', 'username'] }]
    });

    success(res, result, '创建成功');
  } catch (err) {
    if (err && err.scopeError) return scopeDenied(res, err);
    console.error('创建行动项失败:', err);
    error(res, '创建行动项失败', 1, 500);
  }
}

/**
 * PATCH /api/action-items/:id
 */
async function update(req, res) {
  try {
    const { id } = req.params;
    const item = await ActionItem.findByPk(id);
    if (!item) return error(res, '行动项不存在', 1, 404);
    if (!(await canAccessActionItem(req, item))) {
      return error(res, '无权修改此行动项', 1, 403);
    }

    // 改指派与新建指派走同一个数据范围闸门（AC-N1）
    if (req.body.owner_id !== undefined && Number(req.body.owner_id) !== Number(item.owner_id)) {
      const ownerErr = await validateOwnerScope(req, req.body.owner_id, item);
      if (ownerErr) return error(res, ownerErr.msg, ownerErr.biz, ownerErr.http);
    }

    const operator = getOperator(req);
    const updateData = { updated_by: operator.id };

    const fields = ['title', 'description', 'owner_id', 'priority', 'status', 'due_date', 'confirmed_by_user'];
    for (const f of fields) {
      if (req.body[f] !== undefined) updateData[f] = req.body[f];
    }

    if (req.body.status === 'done' && item.status !== 'done') {
      updateData.completed_at = new Date();
    }

    await item.update(updateData);
    await logAudit('action_items', item.id, 'update', operator);

    const result = await ActionItem.findByPk(item.id, {
      include: [{ model: User, as: 'Owner', attributes: ['id', 'name', 'username'] }]
    });

    success(res, result, '更新成功');
  } catch (err) {
    if (err && err.scopeError) return scopeDenied(res, err);
    console.error('更新行动项失败:', err);
    error(res, '更新行动项失败', 1, 500);
  }
}

/**
 * DELETE /api/action-items/:id — 软删除：标记为 cancelled
 */
async function remove(req, res) {
  try {
    const { id } = req.params;
    const item = await ActionItem.findByPk(id);
    if (!item) return error(res, '行动项不存在', 1, 404);

    if (!(await canAccessActionItem(req, item))) {
      return error(res, '无权删除此行动项', 1, 403);
    }

    // 软删除：status=cancelled，非物理删除
    await item.update({ status: 'cancelled', updated_by: getOperator(req).id });
    await logAudit('action_items', id, 'delete', getOperator(req));

    success(res, null, '已取消');
  } catch (err) {
    if (err && err.scopeError) return scopeDenied(res, err);
    console.error('删除行动项失败:', err);
    error(res, '删除行动项失败', 1, 500);
  }
}

module.exports = { list, create, update, remove };
