/**
 * 每日工作日报（v1.40.0 职责装配版）
 * ------------------------------------------------------------------
 * 设计原则：**因人而异**——同一天不同职责的人收到不同重点的日报：
 *   aso_role 有值        → 🍎 ASO 业务块置顶（到榜率/昨日量级/消耗/关键词进出）
 *   cps_role=admin/ops   → 💵 CPS 业务块置顶（昨日实收+构成/7日均/预警数值）
 *   cps_channel_user     → 本渠道 CPS 数据+预警（数据隔离）
 *   admin                → 💰 公司全局经营（GMV总计+各组+独立指标+CPS流水+全年预测）
 *   dept_manager         → 💰 本部门 KPI + 部门预测
 *   人人都有             → 📁 项目进度（职责相关⭐置顶）+ ⏰ 行动项
 *   🎯 结论行            → 扫描全部模块的 ⚠️ 信号按严重度排序（经营落后也点名）
 *
 * 触发（日报逻辑）：工作日 09:40 **人人必发**（除督导）——无异常也发"正常版"；
 * 当日站内去重幂等；启动补偿。重查询(ASO看板/预测/CPS流水)按次运行共享缓存，
 * 不随用户数线性放大。buildRemindersForUser 保持原样（登录弹窗 /me/daily-reminders 同源）。
 */
const cron = require('node-cron');
const { Op } = require('sequelize');
const moment = require('moment');
const {
  User, Project, Department, ActionItem, CpsAlertEvent, CpsChannel, Kpi, CpsDailyMetric, Notification,
} = require('../models');
const notificationService = require('./notificationService');
const { getQuarterTimeProgress } = require('../utils/timeProgress');
const { isDeptInGmvTotal } = require('../utils/gmvComposition');

const EXCLUDED_ROLES = ['supervisor']; // 督导不推送（前端弹窗同口径豁免）
const DIV = '━━━━━━━━━━━━━━';
// 独立业务指标在公司视角展示的清单（口径:不计入总计,仅独立展示）
const INDEPENDENT_KPI_SHOWN = ['学习会员GMV', 'CPS GMV'];

function currentQuarter() {
  const m = new Date().getMonth();
  return m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
}

function projectScope(user) {
  const role = user.role;
  if (role === 'admin' || role === 'super_admin') return {};
  if ((role === 'dept_manager' || role === 'dept') && user.dept_id) return { dept_id: user.dept_id };
  return { [Op.or]: [{ owner_user_id: user.id }, { creator_id: user.id }, { action_owner_user_id: user.id }] };
}

/* ================= 登录弹窗用的每日提醒（保持原样,与 /me/daily-reminders 同源） ================= */
async function buildRemindersForUser(user) {
  const quarter = currentQuarter();
  const scope = projectScope(user);
  const staleDate = moment().subtract(3, 'days').toDate();
  const dueLimit = moment().add(3, 'days').endOf('day').toDate();
  const today = moment().startOf('day');

  const deptInclude = [{ model: Department, attributes: ['id', 'name'] }];

  const riskProjects = await Project.findAll({
    where: { ...scope, quarter, status: '风险' },
    include: deptInclude,
    attributes: ['id', 'name', 'dept_id', 'progress_pct', 'updated_at'],
    order: [['updated_at', 'ASC']],
    limit: 30,
  });
  const staleProjects = await Project.findAll({
    where: { ...scope, quarter, status: { [Op.ne]: '完成' }, updated_at: { [Op.lt]: staleDate } },
    include: deptInclude,
    attributes: ['id', 'name', 'dept_id', 'updated_at'],
    order: [['updated_at', 'ASC']],
    limit: 30,
  });
  const actionItems = await ActionItem.findAll({
    where: {
      owner_id: user.id,
      status: { [Op.in]: ['pending', 'in_progress'] },
      due_date: { [Op.ne]: null, [Op.lte]: dueLimit },
    },
    attributes: ['id', 'title', 'due_date', 'priority'],
    order: [['due_date', 'ASC']],
    limit: 30,
  });

  let cpsAlerts = [];
  const cpsRole = user.cps_role;
  const isCpsChannel = user.role === 'cps_channel_user' || cpsRole === 'channel_user';
  const canSeeAllCps = ['admin', 'super_admin'].includes(user.role) || ['cps_admin', 'cps_ops', 'admin', 'ops'].includes(cpsRole);
  if (isCpsChannel && user.cps_channel_id) {
    cpsAlerts = await CpsAlertEvent.findAll({
      where: { status: 'open', channel_id: user.cps_channel_id },
      include: [{ model: CpsChannel, as: 'channel', attributes: ['id', 'name'] }],
      attributes: ['id', 'title', 'level', 'channel_id', 'stat_date'],
      order: [['created_at', 'DESC']], limit: 30,
    });
  } else if (canSeeAllCps) {
    cpsAlerts = await CpsAlertEvent.findAll({
      where: { status: 'open' },
      include: [{ model: CpsChannel, as: 'channel', attributes: ['id', 'name'] }],
      attributes: ['id', 'title', 'level', 'channel_id', 'stat_date'],
      order: [['created_at', 'DESC']], limit: 30,
    });
  }

  const groups = [];
  if (riskProjects.length) {
    groups.push({
      type: 'risk', title: '风险项目', count: riskProjects.length,
      items: riskProjects.map(p => ({ id: p.id, name: p.name, dept: p.Department?.name || '', progress_pct: p.progress_pct, link: `/projects?focus=${p.id}` })),
    });
  }
  if (staleProjects.length) {
    groups.push({
      type: 'stale', title: '进度未更新（超3天）', count: staleProjects.length,
      items: staleProjects.map(p => ({ id: p.id, name: p.name, dept: p.Department?.name || '', days: moment().diff(moment(p.updated_at), 'days'), link: `/week` })),
    });
  }
  if (actionItems.length) {
    groups.push({
      type: 'action_due', title: '动作项临期/逾期', count: actionItems.length,
      items: actionItems.map(a => {
        const overdue = moment(a.due_date).isBefore(today);
        return { id: a.id, name: a.title, due_date: a.due_date, overdue, priority: a.priority, link: `/action-items` };
      }),
    });
  }
  if (cpsAlerts.length) {
    groups.push({
      type: 'cps_alert', title: '业务预警（CPS）', count: cpsAlerts.length,
      items: cpsAlerts.map(a => ({ id: a.id, name: a.title, level: a.level, channel: a.channel?.name || '', link: `/cps` })),
    });
  }

  const count = groups.reduce((s, g) => s + g.count, 0);
  return { date: moment().format('YYYY-MM-DD'), count, groups };
}

/* ================= 职责判定 ================= */
function isAdminRole(u) { return ['admin', 'super_admin'].includes(u.role); }
function isMgr(u) { return ['dept_manager', 'dept'].includes(u.role) && u.dept_id; }
function hasAso(u) { return !!u.aso_role; }
function hasCpsOps(u) { return ['cps_admin', 'cps_ops', 'admin', 'ops'].includes(u.cps_role || ''); }
function isChannel(u) { return u.role === 'cps_channel_user' || u.cps_role === 'channel_user'; }

function roleBadge(u, deptName) {
  const parts = [];
  if (hasAso(u)) parts.push('ASO 负责人');
  if (!isAdminRole(u) && hasCpsOps(u)) parts.push('CPS 运营');
  if (isAdminRole(u)) parts.push('管理员·全局视角');
  else if (isMgr(u)) parts.push((deptName ? deptName : '部门') + '经理');
  if (isChannel(u)) parts.push('渠道伙伴');
  return parts.join(' · ') || '成员';
}

/* ================= 数字格式 ================= */
function fmtWan(v) {
  const n = Number(v) || 0;
  return Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}亿` : `${Math.round(n)}万`;
}
function fmtYuan(v) { return '¥' + Math.round(Number(v) || 0).toLocaleString(); }
function pct(a, t) { return Number(t) > 0 ? Math.round((Number(a) / Number(t)) * 100) : 0; }

/* ================= 按次运行共享上下文（重查询只算一次） ================= */
async function buildRunContext() {
  const quarter = currentQuarter();
  const year = new Date().getFullYear();
  const tp = Math.round(getQuarterTimeProgress(quarter, year, new Date()));
  const ctx = { quarter, year, tp, deptForecast: new Map() };

  ctx.depts = await Department.findAll({ raw: true }).catch(() => []);
  ctx.deptName = new Map(ctx.depts.map((d) => [d.id, d.name]));
  ctx.kpis = await Kpi.findAll({ where: { quarter, year }, raw: true }).catch(() => []);
  ctx.openAlerts = await CpsAlertEvent.findAll({
    where: { status: 'open' },
    include: [{ model: CpsChannel, as: 'channel', attributes: ['id', 'name'] }],
    order: [['created_at', 'DESC']],
  }).catch(() => []);

  // CPS 昨日流水 + 近7日日均（含渠道维度,渠道账号收窄用）
  const yd = moment().subtract(1, 'day').format('YYYY-MM-DD');
  ctx.cpsYesterday = await CpsDailyMetric.findAll({
    where: { stat_date: yd, deleted_at: null },
    attributes: ['channel_id', 'actual_amount', 'new_sign_amount', 'renewal_amount'],
    raw: true,
  }).catch(() => []);
  ctx.cps7 = await CpsDailyMetric.findAll({
    where: { stat_date: { [Op.gte]: moment().subtract(7, 'day').format('YYYY-MM-DD'), [Op.lt]: moment().format('YYYY-MM-DD') }, deleted_at: null },
    attributes: ['channel_id', 'actual_amount'],
    raw: true,
  }).catch(() => []);

  // ASO 看板（有 aso 角色的人才需要,惰性）
  ctx.getAso = async () => {
    if (ctx._aso !== undefined) return ctx._aso;
    try { ctx._aso = await require('./asoDashboardService').getDashboard({}); }
    catch (e) { ctx._aso = null; }
    return ctx._aso;
  };
  // 预测（公司级/部门级,惰性+缓存）
  ctx.getForecast = async (deptFilter) => {
    const key = deptFilter || 0;
    if (ctx.deptForecast.has(key)) return ctx.deptForecast.get(key);
    let fc = null;
    try { fc = await require('./dashboardForecastService').getForecast(deptFilter ? { deptFilter } : {}); }
    catch (e) { /* 预测失败不影响日报主体 */ }
    ctx.deptForecast.set(key, fc);
    return fc;
  };
  return ctx;
}

/* ================= 业务模块（每个返回 {icon, heading, lines[], signals[]}） ================= */
// signal: {sev, text} —— sev 越小越严重:1 风险/逾期 2 经营落后/量级异常 3 停滞 4 预警 5 临期

async function asoBlock(u, ctx) {
  const d = await ctx.getAso();
  if (!d || !d.summary) return null;
  const s = d.summary;
  const tr = (d.trend || []).slice(-8);
  const ydRow = tr[tr.length - 1];
  const avg7 = tr.slice(0, 7).reduce((x, r) => x + (Number(r.total_volume) || 0), 0) / Math.max(tr.slice(0, 7).length, 1);
  const ydVol = Number(ydRow?.total_volume) || 0;
  const kc = d.keyword_changes || {};
  const lines = [
    `在优化关键词 ${s.optimized_keywords} 个:T3 到榜 ${s.t3_keywords}(${Math.round((s.t3_rate || 0) * 100)}%)· T1-2 ${s.t1_2_keywords}(${Math.round((s.t1_2_rate || 0) * 100)}%)`,
    `昨日量级 ${ydVol.toLocaleString()} · 7日均 ${Math.round(avg7).toLocaleString()}${ydVol >= avg7 ? '(✅高于均值)' : '(⚠️低于均值)'}`,
    `累计消耗 ${fmtYuan(s.total_cost)}${ydRow?.avg_rank != null ? ` · 平均排名 ${ydRow.avg_rank}` : ''}`,
  ];
  if ((kc.new_t3 || []).length || (kc.lost_t3 || []).length) {
    lines.push(`关键词变动:新进T3 ${(kc.new_t3 || []).length} 个 · 掉出T3 ${(kc.lost_t3 || []).length} 个${(kc.lost_t3 || []).length ? '⚠️' : ''}`);
  }
  const signals = [];
  if (avg7 > 0 && ydVol < avg7 * 0.8) signals.push({ sev: 2, text: `ASO 昨日量级低于 7 日均值 ${Math.round((1 - ydVol / avg7) * 100)}%` });
  if ((kc.lost_t3 || []).length) signals.push({ sev: 4, text: `${kc.lost_t3.length} 个关键词掉出 T3` });
  return { icon: '🍎', heading: 'ASO 业务(你负责的重点)', lines, signals };
}

function cpsFlowLines(rows, rows7, label = '') {
  const sum = rows.reduce((x, r) => x + (Number(r.actual_amount) || 0), 0);
  const ns = rows.reduce((x, r) => x + (Number(r.new_sign_amount) || 0), 0);
  const rn = rows.reduce((x, r) => x + (Number(r.renewal_amount) || 0), 0);
  const avg7 = rows7.reduce((x, r) => x + (Number(r.actual_amount) || 0), 0) / 7;
  const lines = [
    `${label}昨日实收 ${fmtYuan(sum)} · 7日均 ${fmtYuan(avg7)}${avg7 > 0 ? (sum >= avg7 ? '(✅)' : `(⚠️低 ${Math.round((1 - sum / avg7) * 100)}%)`) : ''}`,
    `昨日构成:新签 ${fmtYuan(ns)} · 续费 ${fmtYuan(rn)}`,
  ];
  const signals = [];
  if (avg7 > 0 && sum < avg7 * 0.8) signals.push({ sev: 2, text: `CPS 昨日实收低于 7 日均值 ${Math.round((1 - sum / avg7) * 100)}%` });
  return { lines, signals, hasData: rows.length > 0 || rows7.length > 0 };
}

function cpsBlock(u, ctx) {
  const channelScoped = isChannel(u) && u.cps_channel_id;
  const rows = channelScoped ? ctx.cpsYesterday.filter((r) => r.channel_id === u.cps_channel_id) : ctx.cpsYesterday;
  const rows7 = channelScoped ? ctx.cps7.filter((r) => r.channel_id === u.cps_channel_id) : ctx.cps7;
  const { lines, signals, hasData } = cpsFlowLines(rows, rows7);
  if (!hasData) return null;
  return { icon: '💵', heading: channelScoped ? 'CPS 业务(本渠道)' : 'CPS 业务(你负责的重点)', lines, signals };
}

function companyKpiBlock(u, ctx) {
  const lines = [];
  const signals = [];
  const gmv = ctx.kpis.filter((k) => k.indicator_name === 'GMV' && isDeptInGmvTotal(k.dept_id));
  const t = gmv.reduce((s, k) => s + Number(k.target), 0);
  const a = gmv.reduce((s, k) => s + Number(k.actual), 0);
  const r = pct(a, t);
  if (t > 0 || a > 0) {
    lines.push(`部门GMV总计 ${fmtWan(a)}/${fmtWan(t)}(完成 ${r}% vs 进度 ${ctx.tp}%)${r >= ctx.tp ? '✅' : '⚠️'}`);
    if (r < ctx.tp) signals.push({ sev: 2, text: `GMV 总计完成 ${r}% 落后时间进度 ${ctx.tp - r}pp` });
    for (const k of gmv) {
      const rr = pct(k.actual, k.target);
      lines.push(`  · ${ctx.deptName.get(k.dept_id) || '部门' + k.dept_id} ${fmtWan(k.actual)}/${fmtWan(k.target)}(${rr}%)${rr >= ctx.tp ? '✅' : '⚠️落后'}`);
      if (rr < ctx.tp) signals.push({ sev: 2, text: `${ctx.deptName.get(k.dept_id) || ''}GMV 完成 ${rr}% 落后进度` });
    }
  }
  for (const name of INDEPENDENT_KPI_SHOWN) {
    const ks = ctx.kpis.filter((k) => k.indicator_name === name);
    if (!ks.length) continue;
    const tt = ks.reduce((s, k) => s + Number(k.target), 0);
    const aa = ks.reduce((s, k) => s + Number(k.actual), 0);
    const rr = pct(aa, tt);
    lines.push(`  · ${name}(独立) ${fmtWan(aa)}/${fmtWan(tt)}(${rr}%)${rr >= ctx.tp ? '✅' : '⚠️落后'}`);
  }
  return { lines, signals };
}

function deptKpiBlock(u, ctx) {
  const lines = [];
  const signals = [];
  const ks = ctx.kpis.filter((k) => k.dept_id === u.dept_id && (Number(k.target) > 0 || Number(k.actual) > 0));
  for (const k of ks.slice(0, 5)) {
    const rr = pct(k.actual, k.target);
    lines.push(`${k.indicator_name} ${fmtWan(k.actual)}/${fmtWan(k.target)}(完成 ${rr}% vs 进度 ${ctx.tp}%)${rr >= ctx.tp ? '✅' : `⚠️落后 ${ctx.tp - rr}pp`}`);
    if (k.indicator_name === 'GMV' && rr < ctx.tp) signals.push({ sev: 2, text: `${ctx.deptName.get(u.dept_id) || '本部门'}GMV 完成 ${rr}% 落后时间进度 ${ctx.tp - rr}pp` });
  }
  return { lines, signals };
}

async function forecastLine(u, ctx) {
  const fc = await ctx.getForecast(isAdminRole(u) ? null : u.dept_id);
  const gmv = (fc?.indicators || []).find((i) => i.name === 'GMV');
  const fy = gmv?.achievement?.full_year;
  if (!fy) return null;
  const p50 = gmv.horizons?.find((h) => h.key === 'full_year')?.p50;
  return `全年GMV预测 ${fmtWan(p50)}/目标 ${fmtWan(fy.target)} · 达成概率 ${Math.round(fy.prob_pct)}%${fy.gap > 0 ? `(预计缺口 ${fmtWan(fy.gap)})` : '(预计达标✅)'}`;
}

async function projectsBlock(u, ctx) {
  const scope = projectScope(u);
  const projs = await Project.findAll({
    where: { ...scope, quarter: ctx.quarter, status: { [Op.ne]: '完成' } },
    attributes: ['name', 'progress_pct', 'status', 'updated_at'],
    raw: true,
  }).catch(() => []);
  if (!projs.length) return null;
  const staleDate = moment().subtract(3, 'days');
  const asoUser = hasAso(u);
  const pl = projs.map((p) => ({
    ...p,
    stale: moment(p.updated_at).isBefore(staleDate) ? moment().diff(moment(p.updated_at), 'days') : 0,
    star: asoUser && /aso/i.test(p.name || ''),
  })).sort((x, y) => (y.star - x.star) || ((y.status === '风险') - (x.status === '风险')) || (y.stale - x.stale));

  const lines = pl.slice(0, 6).map((p, i) =>
    `${i + 1}. ${String(p.name || '').slice(0, 34)} — ${p.progress_pct || 0}%${p.star ? ' ⭐' : ''}${p.status === '风险' ? ' 🔴风险' : ''}${p.stale ? ` · 停滞${p.stale}天⏸` : ''}`);
  if (pl.length > 6) lines.push(`…等 ${pl.length} 个进行中项目`);

  const riskN = pl.filter((p) => p.status === '风险').length;
  const staleN = pl.filter((p) => p.stale).length;
  const signals = [];
  if (riskN) signals.push({ sev: 1, text: `${riskN} 个风险项目需介入` });
  if (staleN) signals.push({ sev: 3, text: `${staleN} 个项目停滞需推进` });
  return { icon: '📁', heading: `项目进度(${pl.length} 个进行中${asoUser ? ',ASO 相关置顶' : ''})`, lines, signals, focus: riskN + staleN };
}

async function actionsBlock(u) {
  const acts = await ActionItem.findAll({
    where: { owner_id: u.id, status: { [Op.in]: ['pending', 'in_progress'] } },
    attributes: ['title', 'due_date', 'priority'],
    order: [['due_date', 'ASC']],
    raw: true,
  }).catch(() => []);
  const due = acts.filter((a) => a.due_date && moment(a.due_date).isBefore(moment().add(3, 'days').endOf('day')));
  if (!due.length) return { icon: '⏰', heading: null, lines: [], signals: [], focus: 0, total: acts.length };
  const overdue = due.filter((a) => moment(a.due_date).isBefore(moment())).length;
  const lines = due.slice(0, 4).map((a, i) =>
    `${i + 1}. ${String(a.title || '').slice(0, 34)} — 截止 ${moment(a.due_date).format('M/D')}${moment(a.due_date).isBefore(moment()) ? ' ⚠️已逾期' : ''}${a.priority ? ` · ${a.priority}` : ''}`);
  const signals = [];
  if (overdue) signals.push({ sev: 1, text: `${overdue} 个行动项已逾期` });
  if (due.length - overdue > 0) signals.push({ sev: 5, text: `${due.length - overdue} 个行动项临期` });
  return { icon: '⏰', heading: `行动项(${due.length})——按期收口`, lines, signals, focus: due.length, total: acts.length };
}

function alertsBlock(u, ctx) {
  let alerts = [];
  if (isChannel(u) && u.cps_channel_id) alerts = ctx.openAlerts.filter((a) => a.channel_id === u.cps_channel_id);
  else if (isAdminRole(u) || hasCpsOps(u)) alerts = ctx.openAlerts;
  if (!alerts.length) return null;
  const lines = alerts.slice(0, 4).map((c, i) => {
    const mv = Number(c.metric_value); const th = Number(c.threshold_value);
    const nums = Number.isFinite(mv) && Number.isFinite(th) ? ` — ${(mv * 100).toFixed(1)}%(阈值 ${(th * 100).toFixed(0)}%)` : '';
    return `${i + 1}. ${String(c.title || '').replace('[售后退款率监控] ', '')}${nums}`;
  });
  if (alerts.length > 4) lines.push(`…等 ${alerts.length} 条`);
  const worst = alerts.reduce((m, c) => Math.max(m, Number(c.metric_value) || 0), 0);
  const signals = [{ sev: 4, text: `CPS ${alerts.length} 条预警待处理${worst > 1 ? `(最高退款率 ${(worst * 100).toFixed(0)}%,建议优先核查)` : ''}` }];
  return { icon: '📉', heading: `CPS 预警(${alerts.length})——建议核查渠道售后`, lines, signals, focus: alerts.length };
}

/* ================= 组装 ================= */
async function buildDailyReport(u, ctx) {
  const blocks = [];
  // 专属业务置顶
  if (hasAso(u)) { const b = await asoBlock(u, ctx); if (b) blocks.push(b); }
  if ((!isAdminRole(u) && hasCpsOps(u)) || isChannel(u)) { const b = cpsBlock(u, ctx); if (b) blocks.push(b); }

  // 经营数据(管理员/经理)
  const biz = { icon: '💰', heading: null, lines: [], signals: [] };
  if (isAdminRole(u)) {
    const c = companyKpiBlock(u, ctx);
    biz.lines.push(...c.lines); biz.signals.push(...c.signals);
    const flow = cpsFlowLines(ctx.cpsYesterday, ctx.cps7, 'CPS ');
    if (flow.hasData) { biz.lines.push(flow.lines[0]); biz.signals.push(...flow.signals); }
    biz.heading = `公司经营(${ctx.quarter} 时间进度 ${ctx.tp}%)`;
  } else if (isMgr(u)) {
    const d = deptKpiBlock(u, ctx);
    biz.lines.push(...d.lines); biz.signals.push(...d.signals);
    biz.heading = `部门经营(${ctx.deptName.get(u.dept_id) || ''}·${ctx.quarter} 进度 ${ctx.tp}%)`;
  }
  if (biz.heading && (isAdminRole(u) || isMgr(u))) {
    const fl = await forecastLine(u, ctx);
    if (fl) biz.lines.push(fl);
  }
  if (biz.heading && biz.lines.length) blocks.push(biz);

  // 项目/行动项/预警
  const pj = await projectsBlock(u, ctx); if (pj) blocks.push(pj);
  const ac = await actionsBlock(u); if (ac.heading) blocks.push(ac);
  if (isAdminRole(u) || (hasCpsOps(u) && !blocks.some((b) => b.icon === '📉'))) {
    const al = alertsBlock(u, ctx); if (al) blocks.push(al);
  } else if (isChannel(u)) {
    const al = alertsBlock(u, ctx); if (al) blocks.push(al);
  }

  // 结论:全模块信号按严重度排序
  const signals = blocks.flatMap((b) => b.signals || []).sort((a, b) => a.sev - b.sev);
  const conclusion = signals.length ? signals.slice(0, 4).map((s) => s.text).join(';') : '经营与项目节奏正常,保持推进';
  const focus = (pj?.focus || 0) + (ac?.focus || 0) + (blocks.find((b) => b.icon === '📉')?.focus || 0);

  // POPO 文本
  const wd = ['日', '一', '二', '三', '四', '五', '六'][new Date().getDay()];
  const L = [];
  L.push(`📋 每日工作日报 · ${moment().format('M/D')}(周${wd})`);
  L.push(`👤 ${u.name || u.username} | ${roleBadge(u, ctx.deptName.get(u.dept_id))}${focus ? ` | 需关注 ${focus} 项` : ''}`);
  L.push(DIV);
  L.push(`🎯 ${conclusion}`);
  L.push(DIV);
  for (const b of blocks) {
    L.push(`${b.icon} ${b.heading}`);
    for (const line of b.lines) L.push(`  ${line}`);
  }
  if (!blocks.length) L.push('今日名下暂无在办事项,有新预警系统会第一时间提醒你');
  if (ac && !ac.heading && ac.total > 0) L.push(`⏰ 行动项:${ac.total} 个在办,均未临期✅`);
  L.push(DIV);
  L.push('▶ 处理入口:登录系统查看与处理');
  const popoText = L.join('\n');

  // 邮件 HTML(同构分区)
  const emailService = require('./emailService');
  const emailHtml = emailService.renderBasicEmail({
    title: `每日工作日报 · ${moment().format('M/D')}(周${wd})`,
    level: signals.some((s) => s.sev === 1) ? 'warning' : 'info',
    paragraphs: [`${u.name || u.username}(${roleBadge(u, ctx.deptName.get(u.dept_id))})`, `🎯 ${conclusion}`],
    sections: blocks.map((b) => ({ heading: `${b.icon} ${b.heading}`, items: b.lines })),
    footerNote: '每个工作日 9:40 自动发送;可在系统「通知偏好」中调整通道或退订。',
  });

  // 站内摘要
  const inappBody = `🎯 ${conclusion}\n${blocks.map((b) => `${b.icon} ${b.heading}`).join('、')}`;

  return { focus, conclusion, popoText, emailHtml, inappBody };
}

/* ================= 推送与定时 ================= */
async function pushDailyWorkReminders() {
  const stats = { pushed: 0, skipped: 0, filtered: 0 };
  const users = await User.findAll({
    where: { status: 'active', role: { [Op.notIn]: EXCLUDED_ROLES } },
    attributes: ['id', 'username', 'name', 'role', 'dept_id', 'cps_role', 'cps_channel_id', 'aso_role'],
    raw: true,
  });
  const dayStart = moment().startOf('day').toDate();
  const ctx = await buildRunContext();

  for (const u of users) {
    try {
      const exists = await Notification.findOne({
        where: { user_id: u.id, type: 'work_reminder', created_at: { [Op.gte]: dayStart } },
        attributes: ['id'], raw: true,
      });
      if (exists) { stats.skipped++; continue; }

      // 日报逻辑:人人必发(无内容也发"正常版")
      const rep = await buildDailyReport(u, ctx);
      const r = await notificationService.notify([u.id], {
        type: 'work_reminder',
        level: 'info',
        title: `每日工作日报${rep.focus ? ` · ${rep.focus} 项需关注` : ' · 今日正常'}`,
        body: rep.inappBody,
        link: '/week',
        collapseId: `work_reminder_${u.id}`,
        popo: { content: rep.popoText },
        email: {
          subject: `【增长系统】每日工作日报 ${moment().format('M/D')}${rep.focus ? ` · ${rep.focus} 项需关注` : ''}`,
          html: rep.emailHtml,
        },
      });
      if (r.inapp > 0) stats.pushed++;
      else stats.filtered++;
    } catch (e) {
      console.error(`[工作日报] 用户 ${u.id} 推送失败(已忽略):`, e.message);
    }
  }
  console.log(`[工作日报] 完成: 推送 ${stats.pushed}、当日已推跳过 ${stats.skipped}、偏好过滤 ${stats.filtered}`);
  return stats;
}

function initWorkReminderCron() {
  cron.schedule('40 9 * * 1-5', async () => {
    console.log('[工作日报] 开始每日推送...');
    try { await pushDailyWorkReminders(); }
    catch (err) { console.error('[工作日报] 推送失败:', err.message); }
  }, { timezone: 'Asia/Shanghai' });

  setTimeout(async () => {
    try {
      const now = moment();
      const isWeekday = now.isoWeekday() <= 5;
      const past = now.isAfter(moment().startOf('day').add(9, 'hours').add(40, 'minutes'));
      const before18 = now.hour() < 18; // 晚间部署不补推,避免打扰
      if (!isWeekday || !past || !before18) return;
      console.log('[工作日报] 启动补偿检查...');
      await pushDailyWorkReminders();
    } catch (err) { console.error('[工作日报] 启动补偿失败:', err.message); }
  }, 4 * 60 * 1000);

  console.log('[工作日报] 定时任务已注册（工作日 09:40 + 启动补偿,人人必发）');
}

module.exports = {
  buildRemindersForUser,
  buildDailyReport,
  pushDailyWorkReminders,
  initWorkReminderCron,
  EXCLUDED_ROLES,
  _internal: { projectScope, roleBadge, cpsFlowLines, buildRunContext, fmtWan, pct },
};
