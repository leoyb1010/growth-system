const { markScoped } = require('../utils/scopeWhere');
/**
 * 闭环页接口（2026-10 主动能力 P2-13）
 *  GET  /insights/loop?days=30            洞察 → 行动项 → 完成 → 指标变化（管理员全量；部门经理本部门）
 *  GET  /insights/reminder-stats?days=7   各类提醒的 已读 / 反馈 / 采纳（管理员全量；部门经理=本部门收件人）
 *  GET  /insights/weekly                  周度洞察列表（管理员）
 *  POST /insights/weekly/run              立即生成本周洞察草稿（管理员）
 *  POST /insights/weekly/:id/confirm      {action_indexes?: number[]} 确认并分发（管理员）
 *  POST /insights/weekly/:id/dismiss      驳回（管理员）
 * 数据范围：一律用 applyDataScope('project') 注入的 req.dataScope + 共享 projectWhere 收窄，失败关闭。
 */
const { withProjectCycles } = require('../services/projectCycleService');
const { comparableProjectMetric } = require('../utils/projectReportSnapshot');
const { Op } = require('sequelize');
const { ActionItem, Project, ProjectHealthCheck, ProjectOpportunity, WeeklyInsight, User } = require('../models');
const { success, error } = require('../utils/response');
const { clientErrorMessage } = require('../utils/clientError');
const { logAudit } = require('../services/auditLogService');
const { scopeFromRequest, projectWhere } = require('../utils/projectAnalysisScope');
const effectiveness = require('../services/reminderEffectivenessService');
const weeklyInsight = require('../services/weeklyInsightService');

const AI_SOURCES = ['health_check', 'weekly_insight', 'opportunity', 'ai', 'ai_risk', 'ai_kpi', 'forecast_ai'];
const SOURCE_LABEL = { health_check: '项目体检', weekly_insight: '周度洞察', opportunity: '商机', ai: 'AI 建议', ai_risk: 'AI 风险', ai_kpi: 'AI 指标', forecast_ai: '预测诊断' };
const op = (req) => ({ id: req.user?.id, name: req.user?.name || req.user?.username });

/** 闭环页只给管理员与部门经理 */
function allowedViewer(req) {
  return ['super_admin', 'department_manager'].includes(req.access?.role);
}

function windowDays(req, dflt = 30) {
  const n = parseInt(req.query.days, 10);
  return Math.min(Math.max(Number.isInteger(n) ? n : dflt, 1), 180);
}

/** 行动项范围：all 不限；department = 本部门成员负责/创建；self = 本人（同 actionItemController 口径） */
async function actionScopeWhere(req) {
  const s = req.dataScope;
  if (!s) return { id: -1 };
  if (s.type === 'all') return {};
  if (s.type === 'department') {
    const ids = (await User.findAll({ where: { dept_id: s.deptId }, attributes: ['id'], raw: true })).map((u) => u.id);
    if (!ids.length) return { id: -1 };
    return { [Op.or]: [{ owner_id: { [Op.in]: ids } }, { created_by: { [Op.in]: ids } }] };
  }
  return { [Op.or]: [{ owner_id: req.user.id }, { created_by: req.user.id }] };
}

async function loop(req, res) {
  try {
    if (!allowedViewer(req)) return error(res, '需要管理员或部门经理权限', 403, 403);
    const days = windowDays(req, 30);
    const since = new Date(Date.now() - days * 86400000);
    const scope = scopeFromRequest(req);
    const projects = await withProjectCycles(await Project.findAll({ where: projectWhere(scope), attributes: ['id', 'name', 'management_mode', 'progress_pct', 'status'], raw: true }));
    const pmap = new Map(projects.map((p) => [p.id, p]));
    const pids = projects.map((p) => p.id).concat([-1]);

    const isAll = req.dataScope?.type === 'all';
    const { contextVisibleIn } = require('../services/projectHealthCheckService');
    const oppVis = require('../services/opportunityVisibility');
    const allowedIds = new Set(projects.map((p) => Number(p.id)));
    const allChecks = await ProjectHealthCheck.findAll({ where: { project_id: { [Op.in]: pids }, created_at: { [Op.gte]: since } }, attributes: ['id', 'project_id', 'result_json', 'generated_by', 'created_at'], raw: true });
    // 计数只算调用人看得见的记录：与体检详情、商机台账同一口径
    const checks = isAll ? allChecks : allChecks.filter((c) => {
      let res = {};
      try { res = JSON.parse(c.result_json) || {}; } catch (e) { res = {}; }
      return contextVisibleIn(res, allowedIds, c.generated_by);
    });
    const allOpps = await ProjectOpportunity.findAll({ where: { project_id: { [Op.in]: pids }, found_at: { [Op.gte]: since } }, attributes: ['id', 'status', 'project_id', 'source_type', 'context_project_ids'], raw: true });
    const opps = oppVis.filterVisible(allOpps, { allScope: isAll, allowedIds, cpsInternal: oppVis.isCpsInternal(req.access) });
    const insights = isAll ? await WeeklyInsight.findAll({ where: { created_at: { [Op.gte]: since } }, attributes: ['id', 'status'], raw: true }) : [];

    const actions = await ActionItem.findAll({
      where: { [Op.and]: [{ source_type: { [Op.in]: AI_SOURCES }, created_at: { [Op.gte]: since } }, markScoped(await actionScopeWhere(req))] },
      attributes: ['id', 'title', 'status', 'source_type', 'source_id', 'due_date', 'owner_id', 'created_at', 'completed_at'],
      order: [['created_at', 'DESC']], raw: true,
    });
    const owners = new Map((await User.findAll({ where: { id: { [Op.in]: actions.map((a) => a.owner_id).filter(Boolean).concat([-1]) } }, attributes: ['id', 'name'], raw: true })).map((u) => [u.id, u.name]));
    const checkById = new Map(checks.map((c) => [c.id, c]));

    // 指标变化：持续运营只比较同周期、同指标和同目标的实绩达成；不可比时留空。
    const metricChange = (a) => {
      if (a.source_type !== 'health_check') return null;
      const c = checkById.get(a.source_id);
      let snap = null;
      try { snap = c ? JSON.parse(c.result_json).project_snapshot : null; } catch (e) { snap = null; }
      const p = c ? pmap.get(c.project_id) : null;
      if (!p) return null;
      return comparableProjectMetric(snap, p);
    };

    const bySource = {};
    for (const a of actions) {
      const s = bySource[a.source_type] || (bySource[a.source_type] = { source: a.source_type, label: SOURCE_LABEL[a.source_type] || a.source_type, actions: 0, done: 0, open: 0, cancelled: 0 });
      s.actions += 1;
      if (a.status === 'done') s.done += 1;
      else if (a.status === 'cancelled') s.cancelled += 1;
      else s.open += 1;
    }
    const stages = [
      { key: 'insight', label: '洞察', value: checks.length + opps.length + insights.length, detail: { health_check: checks.length, opportunity: opps.length, weekly_insight: insights.length } },
      { key: 'action', label: '行动项', value: actions.length },
      { key: 'done', label: '完成', value: actions.filter((a) => a.status === 'done').length },
      { key: 'moved', label: '指标有变化', value: actions.filter((a) => { const m = metricChange(a); return a.status === 'done' && m && m.from != null && m.to != null && m.to !== m.from; }).length },
    ];
    return success(res, {
      days,
      stages,
      by_source: Object.values(bySource),
      items: actions.slice(0, 50).map((a) => ({
        id: a.id, title: a.title, status: a.status, source_type: a.source_type, source_label: SOURCE_LABEL[a.source_type] || a.source_type,
        owner_name: owners.get(a.owner_id) || null, due_date: a.due_date, created_at: a.created_at, completed_at: a.completed_at,
        metric_change: metricChange(a),
      })),
    });
  } catch (e) {
    if (e.scopeError) return error(res, '数据范围配置异常，请联系管理员', 403, 403);
    console.error('闭环数据读取失败:', e);
    return error(res, '闭环数据读取失败', 1, 500);
  }
}

async function reminderStats(req, res) {
  try {
    if (!allowedViewer(req)) return error(res, '需要管理员或部门经理权限', 403, 403);
    const days = windowDays(req, 7);
    const since = new Date(Date.now() - days * 86400000);
    let userIds = null;
    if (req.dataScope?.type !== 'all') {
      const deptId = req.dataScope?.deptId;
      userIds = deptId ? (await User.findAll({ where: { dept_id: deptId }, attributes: ['id'], raw: true })).map((u) => u.id) : [req.user.id];
    }
    return success(res, { days, rows: await effectiveness.stats({ since, userIds }) });
  } catch (e) {
    console.error('提醒效果统计失败:', e);
    return error(res, '提醒效果统计失败', 1, 500);
  }
}

async function listWeekly(req, res) {
  try {
    const rows = await WeeklyInsight.findAll({ order: [['week_start', 'DESC']], limit: 12 });
    return success(res, rows.map(weeklyInsight.present));
  } catch (e) {
    console.error('周度洞察读取失败:', e);
    return error(res, '周度洞察读取失败', 1, 500);
  }
}

async function runWeekly(req, res) {
  try {
    const row = await weeklyInsight.generate({ force: req.body?.force === true });
    return success(res, weeklyInsight.present(row));
  } catch (e) {
    console.error('周度洞察生成失败:', e);
    return error(res, clientErrorMessage(e, '周度洞察生成失败'), 1, 500);
  }
}

async function loadInsight(req, res) {
  const id = Number(req.params.id);
  const row = Number.isInteger(id) && id > 0 ? await WeeklyInsight.findByPk(id) : null;
  if (!row) { error(res, '洞察不存在', 404, 404); return null; }
  return row;
}

async function confirmWeekly(req, res) {
  try {
    const row = await loadInsight(req, res); if (!row) return;
    const idx = Array.isArray(req.body?.action_indexes) ? req.body.action_indexes.map(Number).filter((n) => Number.isInteger(n) && n >= 0) : null;
    const { created } = await weeklyInsight.confirmAndDistribute(row, { adminUser: req.user, actionIndexes: idx });
    for (const item of created) await logAudit('action_items', item.id, 'create', op(req), null, { title: item.title, source_type: 'weekly_insight', source_id: row.id });
    return success(res, weeklyInsight.present(row), `已分发 ${created.length} 条行动`);
  } catch (e) {
    if (e.statusCode === 409) return error(res, e.message, 409, 409);
    console.error('周度洞察分发失败:', e);
    return error(res, clientErrorMessage(e, '分发失败'), 1, 500);
  }
}

async function dismissWeekly(req, res) {
  try {
    const row = await loadInsight(req, res); if (!row) return;
    await weeklyInsight.dismiss(row, { adminUser: req.user });
    return success(res, weeklyInsight.present(row));
  } catch (e) {
    if (e.statusCode === 409) return error(res, e.message, 409, 409);
    console.error('周度洞察驳回失败:', e);
    return error(res, '驳回失败', 1, 500);
  }
}

module.exports = { loop, reminderStats, listWeekly, runWeekly, confirmWeekly, dismissWeekly, _internal: { allowedViewer, AI_SOURCES } };
