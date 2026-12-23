/**
 * AI 助理只读工具实现（首批 8 个）
 * ------------------------------------------------------------------
 * 约定：每个 handler(args, ctx) 返回 { ok?, denied?, summary, data, sources, truncated? }
 *  · ctx = { req, access, user, scope }；scope 由 toolRunner 用 utils/scopeWhere.requestScope 生成
 *  · 所有查询必须带 scopedWhere / 数据范围；无权限返回 denied:true 而不是抛 500
 *  · data 要小：单工具控制在 ~600 tokens 以内，行数上限写在各自 handler 里
 *  · sources 是给前端渲染的可点引用 [{type,id,title}]，必须来自真实查询结果
 */
const { Op } = require('sequelize');
const {
  Kpi, Project, ProjectUpdateLog, ActionItem, RiskRegister, WeeklyReport, Department,
} = require('../../models');
const { scopedWhere, markScoped } = require('../../utils/scopeWhere');
const { inProjectPeriod } = require('../../utils/projectPeriod');
const { getQuarterTimeProgress } = require('../../utils/timeProgress');

const PROJECT_STATUS = ['未启动', '进行中', '合作中', '阻塞中', '风险', '完成'];
const ACTION_STATUS = ['pending', 'in_progress', 'done', 'cancelled'];
const RISK_STATUS = ['open', 'monitoring', 'mitigated', 'closed'];

// ---------- 小工具 ----------

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function round2(v) { return Math.round(num(v) * 100) / 100; }
function likeText(s) { return String(s).trim(); }
function clip(s, n) { return s == null ? null : String(s).slice(0, n); }
function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

function currentPeriod(now = new Date()) {
  const m = now.getMonth() + 1;
  return { year: now.getFullYear(), quarter: m <= 3 ? 'Q1' : m <= 6 ? 'Q2' : m <= 9 ? 'Q3' : 'Q4' };
}
function intArg(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return fallback;
  return n;
}
function qArg(v) { return typeof v === 'string' && /^Q[1-4]$/.test(v) ? v : null; }
function dateArg(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return v;
}
function fmtDate(d) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function fmtPct(v) { return v == null || !Number.isFinite(Number(v)) ? '—' : `${(Number(v) * 100).toFixed(1)}%`; }

/**
 * 经营预测/周报只支持 all（全公司）与 department（带 deptId）两种范围；
 * 其余范围（self / cps_channel / 缺 deptId）失败关闭，避免 deptFilter=null 放大成全公司口径。
 */
function resolveDeptFilter(scope) {
  if (!scope) return { error: '数据范围未初始化' };
  if (scope.type === 'all') return { deptFilter: null };
  if (scope.type === 'department' && scope.deptId) return { deptFilter: scope.deptId };
  return { error: '当前账号的数据范围不支持该查询' };
}

/**
 * 构造 CPS 专用的 fake req：/api/ai/* 路由的 req.dataScope 是按 project 资源生成的，
 * 对叠加 cps_role='channel_user' 的账号并不是 cps_channel。这里按 access 的 CPS 字段重建，
 * 再交给 cpsAiController.resolveCpsScope（渠道锁定 + 产品白名单）与 maskCpsAiResponse 脱敏。
 */
function buildCpsFakeReq(ctx, body = {}) {
  const a = (ctx.req && ctx.req.access) || {};
  if (a.cpsProductScopeInvalid) {
    const e = new Error('CPS 产品范围配置损坏');
    e.scopeError = true;
    throw e;
  }
  const type = a.cpsDataScopeType || a.dataScopeType;
  const value = a.cpsDataScopeValue ?? a.dataScopeValue;
  if (type === 'cps_channel' && !value) {
    const e = new Error('CPS 渠道账号未绑定渠道');
    e.scopeError = true;
    throw e;
  }
  return {
    body,
    access: a,
    dataScope: {
      type, value,
      productIds: a.cpsProductIds,
      countOnly: a.cpsCountOnly,
      deptId: a.deptId,
      userId: a.userId,
    },
  };
}

// ---------- 1. KPI 概览 ----------
async function getKpiOverview(args, ctx) {
  const now = new Date();
  const period = currentPeriod(now);
  const year = intArg(args.year, period.year, 2000, 2199);
  const quarter = qArg(args.quarter) || period.quarter;
  const where = { year, quarter, ...scopedWhere('kpi', ctx.scope) };
  if (typeof args.indicator === 'string' && args.indicator.trim()) {
    where.indicator_name = { [Op.like]: `%${likeText(args.indicator).slice(0, 40)}%` };
  }
  const rows = await Kpi.findAll({
    where,
    include: [{ model: Department, attributes: ['id', 'name'] }],
    order: [['dept_id', 'ASC'], ['indicator_name', 'ASC']],
    limit: 20,
    raw: true,
    nest: true,
  });
  const items = rows.map((k) => ({
    id: k.id,
    dept: (k.Department && k.Department.name) || '',
    indicator: k.indicator_name,
    target: num(k.target),
    actual: num(k.actual),
    unit: k.unit,
    completion_rate: num(k.target) > 0 ? round2((num(k.actual) / num(k.target)) * 100) : null,
  }));
  return {
    summary: `${year} ${quarter} 共 ${items.length} 条 KPI`,
    data: { year, quarter, time_progress_pct: getQuarterTimeProgress(quarter, year, now), items },
    sources: rows.map((k) => ({ type: 'kpi', id: k.id, title: `${k.indicator_name} ${k.quarter}` })),
    truncated: rows.length >= 20,
  };
}

// ---------- 2. 项目检索 ----------
async function searchProjects(args, ctx) {
  const now = new Date();
  const period = currentPeriod(now);
  const year = intArg(args.year, period.year, 2000, 2199);
  const quarter = qArg(args.quarter) || period.quarter;
  const limit = intArg(args.limit, 8, 1, 15);
  // 顶层 where 保持 inProjectPeriod(scopedWhere(...)) 的形状：scope 标记留在顶层 Op.and[0]，
  // 其余条件平铺到顶层，不额外包一层 Op.and（scopeGuard 只看顶层与 Op.and 前几项）。
  const where = inProjectPeriod(scopedWhere('project', ctx.scope), quarter, year, now);
  if (typeof args.status === 'string' && PROJECT_STATUS.includes(args.status.trim())) {
    where.status = args.status.trim();
  }
  if (typeof args.keyword === 'string' && args.keyword.trim()) {
    where.name = { [Op.like]: `%${likeText(args.keyword).slice(0, 40)}%` };
  }
  if (typeof args.owner === 'string' && args.owner.trim()) {
    where.owner_name = { [Op.like]: `%${likeText(args.owner).slice(0, 30)}%` };
  }
  if (args.riskOnly === true) {
    const threeDaysAgo = new Date(Date.now() - 3 * 86400000);
    if (!Array.isArray(where[Op.and])) where[Op.and] = [];
    where[Op.and].push({
      [Op.or]: [
        { status: { [Op.in]: ['风险', '阻塞中'] } },
        { [Op.and]: [{ status: { [Op.ne]: '完成' } }, { updated_at: { [Op.lt]: threeDaysAgo } }] },
      ],
    });
  }
  const { count, rows } = await Project.findAndCountAll({
    where,
    include: [{ model: Department, attributes: ['id', 'name'] }],
    order: [['updated_at', 'DESC']],
    limit,
    raw: true,
    nest: true,
  });
  const { withProjectCycles } = require('../../services/projectCycleService');
  const enriched = await withProjectCycles(rows, { quarter, year, now });
  const items = enriched.map((p) => ({
    id: p.id,
    name: p.name,
    status: p.status,
    mode: p.management_mode,
    progress_pct: p.management_mode === 'continuous' ? null : p.progress_pct,
    operating_status: p.operating_status || null,
    operating_status_reason: clip(p.operating_status_reason, 120),
    cycle_goal: p.cycle_goal || p.cycleGoal || null,
    owner: p.owner_name,
    priority: p.priority,
    due_date: p.management_mode === 'continuous' ? (p.action_due_date || p.due_date || null) : (p.due_date || p.action_due_date || null),
    updated_at: p.updated_at,
    risk: clip(p.risk_desc, 120),
    next_action: clip(p.next_action, 120),
  }));
  return {
    summary: `${year} ${quarter} 匹配 ${count} 个项目${count > items.length ? `，返回前 ${items.length} 个` : ''}`,
    data: { total: count, items },
    sources: rows.map((p) => ({ type: 'project', id: p.id, title: p.name })),
    truncated: count > items.length,
  };
}

// ---------- 3. 项目详情 ----------
async function getProjectDetail(args, ctx) {
  const projectId = intArg(args.projectId, null, 1, Number.MAX_SAFE_INTEGER);
  if (!projectId) return { ok: false, summary: '缺少 projectId', data: null, sources: [] };
  const project = await Project.findOne({
    where: { id: projectId, ...scopedWhere('project', ctx.scope) },
    include: [{ model: Department, attributes: ['id', 'name'] }],
    raw: true,
    nest: true,
  });
  if (!project) return { ok: false, denied: true, summary: '项目不存在或无权访问', data: { denied: true }, sources: [] };
  const { withProjectCycles } = require('../../services/projectCycleService');
  const [enriched] = await withProjectCycles([project], { quarter: project.quarter, year: project.year, now: new Date() });
  const detail = enriched || project;
  const logLimit = intArg(args.logLimit, 8, 1, 12);
  const logs = await ProjectUpdateLog.findAll({
    where: { project_id: projectId },
    order: [['update_date', 'DESC']],
    limit: logLimit,
    raw: true,
  });
  return {
    summary: `${project.name}：${logs.length} 条更新记录`,
    data: {
      project: {
        id: detail.id,
        name: detail.name,
        status: detail.status,
        mode: detail.management_mode,
        progress_pct: detail.management_mode === 'continuous' ? null : detail.progress_pct,
        operating_status: detail.operating_status || null,
        operating_status_reason: clip(detail.operating_status_reason, 200),
        cycle_goal: detail.cycle_goal || detail.cycleGoal || null,
        owner: detail.owner_name,
        priority: detail.priority,
        due_date: detail.management_mode === 'continuous' ? (detail.action_due_date || detail.due_date || null) : (detail.due_date || detail.action_due_date || null),
        goal: clip(detail.goal, 200),
        risk: clip(detail.risk_desc, 200),
        next_action: clip(detail.next_action, 200),
      },
      logs: logs.map((l) => ({
        date: l.update_date,
        content: clip(l.progress_content, 200),
        status: l.status,
        progress_pct: l.progress_pct,
      })),
    },
    sources: [{ type: 'project', id: project.id, title: project.name }],
    truncated: logs.length >= logLimit,
  };
}

// ---------- 4. CPS 指标 ----------
async function queryCpsMetrics(args, ctx) {
  const { resolveCpsScope, maskCpsAiResponse } = require('../controllers/cpsAiController').__private;
  const cpsDashboardService = require('../../services/cpsDashboardService');
  const fakeReq = buildCpsFakeReq(ctx, { channel_ids: args.channelIds, product_ids: args.productIds });
  const { filters } = resolveCpsScope(fakeReq);
  const start_date = dateArg(args.startDate);
  const end_date = dateArg(args.endDate);
  const raw = await cpsDashboardService.getDashboard({
    ...filters,
    ...(start_date && end_date ? { start_date, end_date } : {}),
    __scoped: true,
  });
  const data = maskCpsAiResponse(fakeReq, raw);
  const period = data.period || {};
  const dod = data.day_over_day || {};
  const top = (data.top_channels || []).slice(0, 5).map((c) => ({
    channel: c.channel_name || c.name || c.channel || `#${c.channel_id || ''}`,
    amount: c.amount,
    count: c.count,
    new_sign: c.new_sign,
    renewal: c.renewal,
    refund_rate: c.refund_rate,
  }));
  const amountText = period.actual_amount != null ? `实收 ${num(period.actual_amount)} 元` : '金额已脱敏';
  return {
    summary: `CPS 区间${amountText}，有效单 ${num(period.effective_count ?? period.actual_count)}`,
    data: {
      period: pick(period, ['new_sign_amount', 'renewal_amount', 'actual_amount', 'actual_count', 'effective_count', 'new_sign', 'renewal', 'refund_rate', 'complaint_rate']),
      day_over_day: pick(dod, ['current_date', 'compare_date', 'actual_amount', 'actual_count', 'refund_count', 'actual_amount_delta_pct', 'refund_count_delta_pct']),
      top_channels: top,
      alert_count: data.alert_count,
      range: data.period_range || null,
    },
    sources: [{ type: 'cps', id: null, title: 'CPS 看板' }],
  };
}

// ---------- 5. ASO 指标 ----------
async function queryAsoMetrics(args, ctx) {
  const asoDashboardService = require('../../services/asoDashboardService');
  const date = dateArg(args.date);
  const start = dateArg(args.startDate);
  const end = dateArg(args.endDate);
  let query = {};
  if (date) {
    const cmp = new Date(`${date}T00:00:00`);
    cmp.setDate(cmp.getDate() - 1);
    query = { date, compare_date: fmtDate(cmp) };
  } else if (start && end) {
    query = { start_date: start, end_date: end };
  } else {
    const endD = new Date();
    const startD = new Date(Date.now() - 29 * 86400000);
    query = { start_date: fmtDate(startD), end_date: fmtDate(endD) };
  }
  if (args.productIds) {
    query.product_ids = Array.isArray(args.productIds) ? args.productIds.join(',') : String(args.productIds);
  }
  const data = await asoDashboardService.getDashboard(query);
  const summary = data.summary || data.current || {};
  const kc = data.keyword_changes || {};
  return {
    summary: `ASO ${date || (start && end ? `${start}~${end}` : '近 30 天')}：T1 到榜率 ${fmtPct(summary.t1_rate)}，T3 到榜率 ${fmtPct(summary.t3_rate)}`,
    data: {
      summary: pick(summary, ['optimized_keywords', 't1_keywords', 't1_rate', 't3_keywords', 't3_rate', 'total_volume', 'total_cost']),
      compare: data.compare ? pick(data.compare, ['t1_rate', 't3_rate', 'optimized_keywords']) : null,
      delta: data.delta ? pick(data.delta, ['t1_rate', 't3_rate', 'optimized_keywords']) : null,
      keyword_changes: {
        new_t1: (kc.new_t1 || []).slice(0, 5),
        lost_t1: (kc.lost_t1 || []).slice(0, 5),
        new_t3: (kc.new_t3 || []).slice(0, 5),
        lost_t3: (kc.lost_t3 || []).slice(0, 5),
      },
    },
    sources: [{ type: 'aso', id: null, title: 'ASO 看板' }],
  };
}

// ---------- 6. 预测 ----------
async function queryForecast(args, ctx) {
  const domain = args.domain === 'cps' ? 'cps' : 'overall';
  if (domain === 'cps') {
    const { resolveCpsScope, maskCpsAiResponse } = require('../controllers/cpsAiController').__private;
    const cpsForecastService = require('../../services/cpsForecastService');
    const fakeReq = buildCpsFakeReq(ctx, {});
    const { filters } = resolveCpsScope(fakeReq);
    const raw = await cpsForecastService.getForecast({ ...filters });
    const data = maskCpsAiResponse(fakeReq, raw);
    return {
      summary: data.insufficient_data ? 'CPS 预测数据不足（需≥7 天连续日数据）' : `CPS 预测截至 ${data.as_of || '—'}`,
      data: {
        as_of: data.as_of,
        insufficient_data: !!data.insufficient_data,
        horizons: (data.horizons || []).map((h) => ({
          key: h.key,
          label: h.label,
          confidence: h.confidence,
          baseline: h.baseline,
          scenario: h.scenario,
        })),
      },
      sources: [{ type: 'forecast', id: null, title: 'CPS 预测' }],
    };
  }
  const scopeCheck = resolveDeptFilter(ctx.scope);
  if (scopeCheck.error) {
    return { ok: false, denied: true, summary: scopeCheck.error, data: { denied: true }, sources: [] };
  }
  const dashboardForecastService = require('../../services/dashboardForecastService');
  const year = intArg(args.year, new Date().getFullYear(), 2000, 2199);
  const rawScenario = args.scenario === 'pessimistic' ? 'conservative' : args.scenario;
  const scenario = ['optimistic', 'neutral', 'conservative'].includes(rawScenario) ? rawScenario : 'neutral';
  const data = await dashboardForecastService.getForecast({
    year,
    factors: { scenario },
    deptFilter: scopeCheck.deptFilter,
  });
  const indicators = (data.indicators || []).slice(0, 8).map((i) => ({
    name: i.name,
    unit: i.unit,
    basis: pick(i.basis || {}, ['current_quarter', 'time_progress_pct', 'current_actual', 'current_target', 'attainment_pct', 'year_target', 'direction', 'quarter_state', 'year_state']),
    quarter_projection: (i.quarter_projection || []).map((q) => pick(q, ['quarter', 'value', 'target', 'is_actual', 'is_current'])),
    horizons: (i.horizons || []).map((h) => pick(h, ['key', 'label', 'p50', 'p25', 'p75', 'confidence', 'state'])),
  }));
  return {
    summary: `经营预测 ${year}（${scenario}）`,
    data: {
      as_of: data.as_of,
      year: data.year,
      current_quarter: data.current_quarter,
      quarter_time_progress_pct: data.quarter_time_progress_pct,
      achievement: pick(data.achievement || {}, ['current_quarter', 'full_year']),
      indicators,
    },
    sources: [{ type: 'forecast', id: null, title: '经营预测' }],
  };
}

// ---------- 7. 周报 ----------
function formatNextFocus(content) {
  if (!content) return '';
  const list = Array.isArray(content.next_week_key_work) ? content.next_week_key_work : null;
  if (list && list.length) {
    return list.slice(0, 6)
      .map((x) => (typeof x === 'string' ? x : (x && (x.content || x.title || x.text || x.name)) || ''))
      .filter(Boolean).join('；').slice(0, 300);
  }
  const legacy = content.next_week_focus;
  if (typeof legacy === 'string') return clip(legacy, 200);
  if (legacy && typeof legacy === 'object') {
    const arr = [].concat(legacy.upcoming_projects || [], legacy.follow_up_items || []);
    return arr.slice(0, 6)
      .map((x) => (typeof x === 'string' ? x : (x && (x.name || x.title || x.content)) || ''))
      .filter(Boolean).join('；').slice(0, 300);
  }
  return '';
}

async function queryWeeklyReport(args, ctx) {
  const reportId = intArg(args.reportId, null, 1, Number.MAX_SAFE_INTEGER);
  const scopeCheck = resolveDeptFilter(ctx.scope);
  if (scopeCheck.error) {
    return { ok: false, denied: true, summary: scopeCheck.error, data: { denied: true }, sources: [] };
  }
  const deptFilter = scopeCheck.deptFilter;
  const { filterReportContentForDept } = require('../../controllers/weeklyReportController').__private;
  let report = null;
  let content = null;
  let rows;
  if (reportId) {
    const one = await WeeklyReport.findOne({ where: markScoped({ id: reportId }) });
    rows = one ? [one] : [];
  } else {
    rows = await WeeklyReport.findAll({
      where: markScoped({}),
      order: [['week_end', 'DESC'], ['generated_at', 'DESC']],
      limit: deptFilter ? 20 : 1,
    });
  }
  if (!rows.length) return { ok: false, summary: '暂无周报', data: null, sources: [] };

  if (deptFilter) {
    const dept = await Department.findByPk(deptFilter);
    const perms = (ctx.access && ctx.access.permissions) || [];
    for (const candidate of rows) {
      const filtered = await filterReportContentForDept(candidate.content_json || {}, deptFilter, dept ? dept.name : '', {
        canSeeCps: perms.includes('cps.read') || perms.includes('*'),
        canSeeAso: perms.includes('aso.read') || perms.includes('*'),
      });
      if (filtered.hasData) {
        report = candidate;
        content = filtered.content || {};
        break;
      }
    }
    if (!report) return { ok: false, denied: true, summary: '无权查看该周报', data: { denied: true }, sources: [] };
  } else {
    report = rows[0];
    content = report.content_json || {};
  }
  const summary = {
    week_start: report.week_start,
    week_end: report.week_end,
    conclusion: clip(content.week_conclusion || content.conclusion || '', 300),
    key_changes: Array.isArray(content.key_changes) ? content.key_changes.slice(0, 5) : [],
    next_focus: formatNextFocus(content),
  };
  return {
    summary: `周报 ${report.week_start}~${report.week_end}`,
    data: summary,
    sources: [{ type: 'weekly_report', id: report.id, title: `周报 ${report.week_start}` }],
  };
}

// ---------- 8. 行动项与风险 ----------
async function queryActionsRisks(args, ctx) {
  const type = args.type === 'risk' ? 'risk' : 'action';
  const limit = intArg(args.limit, 10, 1, 15);
  if (type === 'action') {
    const where = { ...scopedWhere('action_item', ctx.scope) };
    if (typeof args.status === 'string' && ACTION_STATUS.includes(args.status.trim())) where.status = args.status.trim();
    const rows = await ActionItem.findAll({ where, order: [['updated_at', 'DESC']], limit, raw: true });
    return {
      summary: `${rows.length} 条行动项`,
      data: { items: rows.map((r) => ({ id: r.id, title: r.title, status: r.status, priority: r.priority, due_date: r.due_date, owner_id: r.owner_id })) },
      sources: rows.map((r) => ({ type: 'action_item', id: r.id, title: r.title })),
    };
  }
  const where = { ...scopedWhere('risk_register', ctx.scope) };
  if (typeof args.status === 'string' && RISK_STATUS.includes(args.status.trim())) where.status = args.status.trim();
  const projectId = intArg(args.projectId, null, 1, Number.MAX_SAFE_INTEGER);
  if (projectId) where.project_id = projectId;
  const rows = await RiskRegister.findAll({ where, order: [['updated_at', 'DESC']], limit, raw: true });
  return {
    summary: `${rows.length} 条风险`,
    data: { items: rows.map((r) => ({ id: r.id, title: r.title, status: r.status, risk_level: r.risk_level, project_id: r.project_id, owner_id: r.owner_id })) },
    sources: rows.map((r) => ({ type: 'risk_register', id: r.id, title: r.title })),
  };
}

const HANDLERS = {
  get_kpi_overview: getKpiOverview,
  search_projects: searchProjects,
  get_project_detail: getProjectDetail,
  query_cps_metrics: queryCpsMetrics,
  query_aso_metrics: queryAsoMetrics,
  query_forecast: queryForecast,
  query_weekly_report: queryWeeklyReport,
  query_actions_risks: queryActionsRisks,
};

module.exports = { HANDLERS, _internal: { likeText, currentPeriod, resolveDeptFilter, buildCpsFakeReq, formatNextFocus } };
