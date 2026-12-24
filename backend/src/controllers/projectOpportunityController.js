/**
 * 商机台账（商机雷达一期）
 *  POST  /projects/:id/opportunities/search   对一项重点工作跑一次多源搜索并落库
 *  GET   /projects/:id/opportunities          该项目的商机
 *  GET   /opportunities                       跨项目商机（按项目数据范围收窄）
 *  GET   /opportunities/status                联网检索配置状态 + 每日上限
 *  PATCH /opportunities/:id                   状态机：new → seen；new/seen → adopted（生成行动项）/ ignored（必填原因）
 *
 * 权限：路由层 ai.use + applyDataScope('project')；每条读写复用共享 project scope，重新核验建议来源。
 * 采纳会写行动项，因此额外要求 action_item.create。
 */
const { Op } = require('sequelize');
const { sequelize, Project, ProjectOpportunity, ActionItem, User } = require('../models');
const { success, error } = require('../utils/response');
const { clientErrorMessage } = require('../utils/clientError');
const { logAudit } = require('../services/auditLogService');
const { scopeFromRequest, projectWhere } = require('../utils/projectAnalysisScope');
const svc = require('../services/opportunitySearchService');
const webSearch = require('../services/search/webSearchAdapter');
const { todayString, addDays } = require('../utils/businessDate');

const STATUSES = ['new', 'seen', 'adopted', 'ignored'];
const TYPES = ['partner', 'channel', 'budget', 'policy', 'rival', 'internal', 'direction'];
const IGNORE_REASONS = ['已在跟进', '不相关', '时机不对', '来源不可信', '其他'];
const op = (req) => ({ id: req.user?.id, name: req.user?.name || req.user?.username });
const escapeLike = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`);

async function loadProjectInScope(req, res, projectId) {
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) { error(res, '项目不存在或无权访问', 403, 403); return null; }
  const p = await Project.findOne({ where: { [Op.and]: [{ id }, projectWhere(scopeFromRequest(req))] } });
  if (!p) { error(res, '项目不存在或无权访问', 403, 403); return null; }
  return p;
}

/** 跨项目列表的范围：与项目列表同一口径（all / department / self=负责或创建） */
async function scopeWhere(req) {
  const where = projectWhere(scopeFromRequest(req));
  const ids = await Project.findAll({ where, attributes: ['id'], raw: true });
  return { project_id: { [Op.in]: ids.map((r) => r.id).concat([-1]) } };
}

// 自由文本可能引用多个同行项目，不能只过滤单个 RelatedProject 关联。
// 每次读取按现行权限重验所有来源；来源不明的旧内部建议仅全范围可读，原数据不删除。
async function visibleRows(rows, req) {
  const scope = scopeFromRequest(req);
  const projects = await Project.findAll({ where: projectWhere(scope), attributes: ['id'], raw: true });
  const allowed = new Set(projects.map(p => Number(p.id)));
  const vis = require('../services/opportunityVisibility');
  const ctx = { allScope: scope.type === 'all', allowedIds: allowed, cpsInternal: vis.isCpsInternal(req.access) };
  return rows.flatMap(row => {
    const data = row.toJSON ? row.toJSON() : { ...row };
    if (!vis.isVisible(data, ctx)) return [];
    if (data.related_project_id && !allowed.has(Number(data.related_project_id))) {
      data.related_project_id = null;
      data.RelatedProject = null;
    }
    delete data.context_project_ids;
    return [data];
  });
}

// SQLite :memory: 共用连接，串行进入事务避免嵌套 BEGIN；真正的互斥仍由 DB 条件更新保证，
// 因而多进程/文件库不依赖这个进程内队列来防重复采纳。
let sqliteTransitionQueue = Promise.resolve();
function transitionTransaction(fn) {
  const run = () => sequelize.transaction({ type: 'IMMEDIATE' }, fn);
  if (sequelize.getDialect() !== 'sqlite') return sequelize.transaction(fn);
  const pending = sqliteTransitionQueue.then(run, run);
  sqliteTransitionQueue = pending.catch(() => {});
  return pending;
}

async function status(req, res) {
  return success(res, { web_search: webSearch.configStatus(), daily_limit: svc.DAILY_LIMIT, ignore_reasons: IGNORE_REASONS });
}

async function search(req, res) {
  try {
    const project = await loadProjectInScope(req, res, req.params.id);
    if (!project) return;
    const r = await svc.searchForProject({ project, user: req.user, scope: scopeFromRequest(req), access: req.access });
    // 审计枚举只有 create/update/delete 且 record_id 非空：一次搜索按「为该项目创建了一次搜索记录」入账
    await logAudit('project_opportunity_searches', project.id, 'create', op(req), null, { project_id: project.id, run_id: r.run_id, created: r.created, skipped: r.skipped, dropped: r.dropped, sources: r.sources, errors: r.errors });
    const rows = await ProjectOpportunity.findAll({ where: { project_id: project.id }, order: [['status', 'ASC'], ['found_at', 'DESC'], ['id', 'DESC']] });
    return success(res, { ...r, remaining: r.remaining ?? null, rows: await visibleRows(rows, req) });
  } catch (e) {
    if (e.busy) return error(res, e.message, 409, 409);
    if (e.dailyLimit) return error(res, e.message, 429, 429);
    if (e.scopeError) return error(res, '数据范围配置异常，请联系管理员', 403, 403);
    console.error('商机搜索失败:', e);
    return error(res, clientErrorMessage(e, '商机搜索失败，请稍后重试'), 1, 500);
  }
}

async function listForProject(req, res) {
  try {
    const project = await loadProjectInScope(req, res, req.params.id);
    if (!project) return;
    const rows = await ProjectOpportunity.findAll({ where: { project_id: project.id }, order: [['status', 'ASC'], ['found_at', 'DESC'], ['id', 'DESC']], include: [{ model: Project, as: 'RelatedProject', attributes: ['id', 'name', 'owner_name'] }] });
    return success(res, await visibleRows(rows, req));
  } catch (e) {
    if (e.scopeError) return error(res, '数据范围配置异常，请联系管理员', 403, 403);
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
    if (project_id && Number.isInteger(Number(project_id))) where[Op.and] = [{ project_id: Number(project_id) }];
    if (q && String(q).trim()) {
      const like = `%${escapeLike(String(q).trim().slice(0, 50))}%`;
      where[Op.and] = [...(where[Op.and] || []), { [Op.or]: [{ title: { [Op.like]: like } }, { summary: { [Op.like]: like } }, { evidence_quote: { [Op.like]: like } }] }];
    }
    const limit = Math.min(300, Math.max(1, Math.floor(Number(req.query.limit) || 200)));
    const include = [{ model: Project, attributes: ['id', 'name', 'owner_name', 'dept_id', 'type', 'status'] }, { model: Project, as: 'RelatedProject', attributes: ['id', 'name'] }];
    const vis = require('../services/opportunityVisibility');
    const ctx = { allScope: scopeFromRequest(req).type === 'all', allowedIds: new Set(where.project_id[Op.in].map(Number)),
      cpsInternal: vis.isCpsInternal(req.access) };
    const { picked } = await vis.findVisible({ where, ctx, limit, include });
    return success(res, await visibleRows(picked, req));
  } catch (e) {
    if (e.scopeError) return error(res, '数据范围配置异常，请联系管理员', 403, 403);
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
    if (!(await visibleRows([row], req)).length) return error(res, '商机不存在或无权访问', 403, 403);
    const next = String(req.body?.status || '');
    if (!STATUSES.includes(next) || next === 'new') return error(res, '不支持的状态', 400, 400);
    // 处理商机是写操作：只读账号（督导等）不能把负责人眼里的商机标成已看 / 忽略
    if (!(req.access?.permissions || []).includes('action_item.create')) return error(res, '需要 action_item.create 权限才能处理商机', 403, 403);
    if (row.status === 'adopted' || row.status === 'ignored') return error(res, '该商机已处理，不能再改', 409, 409);
    const before = row.toJSON();
    const patch = { status: next, updated_by: req.user.id };
    let actionValues = null;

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
      // 接收者要读得到行动项（与行动项接口同一道门）：渠道账号 / 专项账号不能被指派
      const { findAssignableOwner } = require('../utils/recipientEligibility');
      const owner = await findAssignableOwner(ownerId);
      if (!owner) return error(res, '负责人不存在、已停用或没有行动项查看权限，请选择其他在职内部负责人', 400, 400);
      if (!await require('../services/actionSourceService').canReadActionSource(owner, { source_type: 'opportunity' }, row)) {
        return error(res, '负责人无权查看此商机来源，请选择有权限的负责人', 403, 403);
      }
      // 负责人范围：self 只能派给自己；department 只能派本部门；all 不限（与 actionItemController 口径一致）
      const scopeType = req.dataScope?.type || req.access?.dataScopeType;
      if (scopeType === 'self' && owner.id !== req.user.id) return error(res, '当前范围只能把行动项派给自己', 403, 403);
      if (scopeType === 'department' && owner.dept_id !== req.user.dept_id) return error(res, '只能把行动项派给本部门成员', 403, 403);
      const dueRaw = req.body?.due_date ? new Date(req.body.due_date) : null;
      const dueDate = dueRaw && !Number.isNaN(dueRaw.getTime()) ? dueRaw.toISOString().slice(0, 10) : addDays(todayString(), 7);
      actionValues = {
        title,
        description: [`来自商机 #${row.id}：${row.title}`, row.evidence_quote ? `依据：${row.evidence_quote}` : '', row.source_url || ''].filter(Boolean).join('\n'),
        owner_id: owner.id, priority: row.confidence === 'high' ? 'high' : 'medium', status: 'pending',
        due_date: dueDate,
        source_type: 'opportunity', source_id: row.id, created_by_ai: true, confirmed_by_user: true,
        created_by: req.user.id, updated_by: req.user.id,
      };
    }
    let item = null;
    await transitionTransaction(async transaction => {
      const [claimed] = await ProjectOpportunity.update(
        { status: next, updated_by: req.user.id },
        { where: { id: row.id, status: before.status }, transaction },
      );
      if (claimed !== 1) {
        const conflict = new Error('商机状态已变化，请刷新后重试');
        conflict.statusCode = 409;
        throw conflict;
      }
      if (actionValues) {
        item = await ActionItem.create(actionValues, { transaction });
        patch.adopted_action_item_id = item.id;
      }
      await row.update(patch, { transaction });
    });
    if (item) await logAudit('action_items', item.id, 'create', op(req), null, { title: item.title, source_type: 'opportunity', source_id: row.id });
    await logAudit('project_opportunities', row.id, 'update', op(req), before, row.toJSON());
    return success(res, (await visibleRows([row], req))[0]);
  } catch (e) {
    if (e.statusCode === 409) return error(res, e.message, 409, 409);
    if (e.scopeError) return error(res, '数据范围配置异常，请联系管理员', 403, 403);
    console.error('更新商机失败:', e);
    return error(res, clientErrorMessage(e, '更新商机失败'), 1, 500);
  }
}

module.exports = { status, search, listForProject, listAll, update, _internal: { scopeWhere, IGNORE_REASONS, STATUSES, TYPES } };
