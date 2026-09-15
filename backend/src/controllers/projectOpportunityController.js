/**
 * 商机台账（商机雷达一期）
 *  POST  /projects/:id/opportunities/search   对一项重点工作跑一次多源搜索并落库
 *  GET   /projects/:id/opportunities          该项目的商机
 *  GET   /opportunities                       跨项目商机（按项目数据范围收窄）
 *  GET   /opportunities/status                联网检索配置状态 + 每日上限
 *  PATCH /opportunities/:id                   状态机：new → seen；new/seen → adopted（生成行动项）/ ignored（必填原因）
 *
 * 权限：路由层 ai.use + applyDataScope('project')；每条读写都再过 canReadProject（失败关闭）。
 * 采纳会写行动项，因此额外要求 action_item.create。
 */
const { Op } = require('sequelize');
const { Project, ProjectOpportunity, ActionItem, User } = require('../models');
const { success, error } = require('../utils/response');
const { clientErrorMessage } = require('../utils/clientError');
const { logAudit } = require('../services/auditLogService');
const { canReadProject } = require('./projectController');
const svc = require('../services/opportunitySearchService');
const webSearch = require('../services/search/webSearchAdapter');

const STATUSES = ['new', 'seen', 'adopted', 'ignored'];
const TYPES = ['partner', 'channel', 'budget', 'policy', 'rival', 'internal', 'direction'];
const IGNORE_REASONS = ['已在跟进', '不相关', '时机不对', '来源不可信', '其他'];
const op = (req) => ({ id: req.user?.id, name: req.user?.name || req.user?.username });
const escapeLike = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`);

async function loadProjectInScope(req, res, projectId) {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) { error(res, '项目不存在或无权访问', 403, 403); return null; }
  const p = await Project.findByPk(id);
  if (!p || !canReadProject(p, req)) { error(res, '项目不存在或无权访问', 403, 403); return null; }
  return p;
}

/** 跨项目列表的范围：与项目列表同一口径（all / department / self=负责或创建） */
async function scopeWhere(req) {
  const type = req.dataScope?.type || req.access?.dataScopeType;
  if (type === 'all') return {};
  if (type === 'department') return { dept_id: req.dataScope?.deptId ?? req.access?.deptId ?? -1 };
  const uid = req.dataScope?.userId || req.user?.id;
  const or = [{ owner_user_id: uid }, { creator_id: uid }];
  if (req.user?.name) or.push({ owner_name: req.user.name });
  const ids = await Project.findAll({ where: { [Op.or]: or }, attributes: ['id'], raw: true });
  return { project_id: { [Op.in]: ids.map((r) => r.id).concat([-1]) } };
}

async function status(req, res) {
  return success(res, { web_search: webSearch.configStatus(), daily_limit: svc.DAILY_LIMIT, ignore_reasons: IGNORE_REASONS });
}

async function search(req, res) {
  try {
    const project = await loadProjectInScope(req, res, req.params.id);
    if (!project) return;
    const lim = svc.checkDailyLimit(req.user.id);
    if (!lim.ok) return error(res, `今天的商机搜索次数已用完（每人每日 ${svc.DAILY_LIMIT} 次），明天再试`, 429, 429);
    const r = await svc.searchForProject({ project, user: req.user, deptFilter: req.deptFilter || null });
    // 审计枚举只有 create/update/delete 且 record_id 非空：一次搜索按「为该项目创建了一次搜索记录」入账
    await logAudit('project_opportunity_searches', project.id, 'create', op(req), null, { project_id: project.id, run_id: r.run_id, created: r.created, skipped: r.skipped, dropped: r.dropped, sources: r.sources, errors: r.errors });
    const rows = await ProjectOpportunity.findAll({ where: { project_id: project.id }, order: [['status', 'ASC'], ['found_at', 'DESC'], ['id', 'DESC']] });
    return success(res, { ...r, remaining: lim.remaining, rows });
  } catch (e) {
    console.error('商机搜索失败:', e);
    return error(res, clientErrorMessage(e, '商机搜索失败，请稍后重试'), 1, 500);
  }
}

async function listForProject(req, res) {
  try {
    const project = await loadProjectInScope(req, res, req.params.id);
    if (!project) return;
    const rows = await ProjectOpportunity.findAll({ where: { project_id: project.id }, order: [['status', 'ASC'], ['found_at', 'DESC'], ['id', 'DESC']], include: [{ model: Project, as: 'RelatedProject', attributes: ['id', 'name', 'owner_name'] }] });
    return success(res, rows);
  } catch (e) {
    console.error('读取项目商机失败:', e);
    return error(res, '读取商机失败', 1, 500);
  }
}

async function listAll(req, res) {
  try {
    const where = await scopeWhere(req);
    const { status: st, type, project_id, q } = req.query;
    if (st) {
      const list = String(st).split(',').filter((s) => STATUSES.includes(s));
      if (list.length) where.status = { [Op.in]: list };
    }
    if (type && TYPES.includes(String(type))) where.opportunity_type = String(type);
    if (project_id && Number.isInteger(Number(project_id))) where.project_id = Number(project_id);
    if (q && String(q).trim()) {
      const like = `%${escapeLike(String(q).trim().slice(0, 50))}%`;
      where[Op.and] = [{ [Op.or]: [{ title: { [Op.like]: like } }, { summary: { [Op.like]: like } }, { evidence_quote: { [Op.like]: like } }] }];
    }
    const limit = Math.min(300, Math.max(1, Number(req.query.limit) || 200));
    const rows = await ProjectOpportunity.findAll({
      where, limit, order: [['found_at', 'DESC'], ['id', 'DESC']],
      include: [{ model: Project, attributes: ['id', 'name', 'owner_name', 'dept_id', 'type', 'status'] }, { model: Project, as: 'RelatedProject', attributes: ['id', 'name'] }],
    });
    return success(res, rows);
  } catch (e) {
    console.error('读取商机台账失败:', e);
    return error(res, '读取商机失败', 1, 500);
  }
}

async function update(req, res) {
  try {
    const id = Number(req.params.id);
    const row = Number.isInteger(id) && id > 0 ? await ProjectOpportunity.findByPk(id) : null;
    if (!row) return error(res, '商机不存在或无权访问', 404, 404);
    const project = await loadProjectInScope(req, res, row.project_id);
    if (!project) return;
    const next = String(req.body?.status || '');
    if (!STATUSES.includes(next) || next === 'new') return error(res, '不支持的状态', 400, 400);
    if (row.status === 'adopted' || row.status === 'ignored') return error(res, '该商机已处理，不能再改', 409, 409);
    const before = row.toJSON();
    const patch = { status: next, updated_by: req.user.id };

    if (next === 'ignored') {
      const reason = String(req.body?.ignore_reason || '').trim().slice(0, 100);
      if (!reason) return error(res, '忽略必须写原因（用于给同类来源降权）', 400, 400);
      patch.ignore_reason = reason;
    }
    if (next === 'adopted') {
      if (!(req.access?.permissions || []).includes('action_item.create')) return error(res, '需要 action_item.create 权限才能采纳成行动项', 403, 403);
      // 标题优先用「建议第一步」，太短（LLM 偶尔只给一个词）就退回商机标题
      const fallback = row.action && String(row.action).trim().length >= 4 ? row.action : row.title;
      const title = String(req.body?.action_title || fallback).trim().slice(0, 200);
      if (title.length < 2) return error(res, '行动项标题不能为空', 400, 400);
      const ownerId = Number(req.body?.owner_id) || project.owner_user_id || req.user.id;
      const owner = await User.findByPk(ownerId, { attributes: ['id', 'dept_id', 'status'] });
      if (!owner || owner.status !== 'active') return error(res, '负责人不存在或不可用', 400, 400);
      // 负责人范围：self 只能派给自己；department 只能派本部门；all 不限（与 actionItemController 口径一致）
      const scopeType = req.dataScope?.type || req.access?.dataScopeType;
      if (scopeType === 'self' && owner.id !== req.user.id) return error(res, '当前范围只能把行动项派给自己', 403, 403);
      if (scopeType === 'department' && owner.dept_id !== req.user.dept_id) return error(res, '只能把行动项派给本部门成员', 403, 403);
      const dueRaw = req.body?.due_date ? new Date(req.body.due_date) : new Date(Date.now() + 7 * 86400000);
      const due = Number.isNaN(dueRaw.getTime()) ? new Date(Date.now() + 7 * 86400000) : dueRaw;
      const item = await ActionItem.create({
        title,
        description: [`来自商机 #${row.id}：${row.title}`, row.evidence_quote ? `依据：${row.evidence_quote}` : '', row.source_url || ''].filter(Boolean).join('\n'),
        owner_id: owner.id, priority: row.confidence === 'high' ? 'high' : 'medium', status: 'pending',
        due_date: due.toISOString().slice(0, 10),
        source_type: 'opportunity', source_id: row.id, created_by_ai: true, confirmed_by_user: true,
        created_by: req.user.id, updated_by: req.user.id,
      });
      await logAudit('action_items', item.id, 'create', op(req), null, { title, source_type: 'opportunity', source_id: row.id });
      patch.adopted_action_item_id = item.id;
    }
    await row.update(patch);
    await logAudit('project_opportunities', row.id, 'update', op(req), before, row.toJSON());
    return success(res, row);
  } catch (e) {
    console.error('更新商机失败:', e);
    return error(res, clientErrorMessage(e, '更新商机失败'), 1, 500);
  }
}

module.exports = { status, search, listForProject, listAll, update, _internal: { scopeWhere, IGNORE_REASONS, STATUSES, TYPES } };
