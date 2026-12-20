/** 只读快捷查询。每个入口先走现有权限和范围中间件，拒绝时不进入数据库查询或 AI。 */
const { Op, fn, col, where: sqWhere } = require('sequelize');
const { sequelize, Kpi, Project, CpsDailyMetric, CpsAlertEvent, AsoDailyKeywordMetric,
  AsoKeyword, ForecastAlertEvent } = require('../models');
const { applyDataScope, requirePermission } = require('../middleware/auth');
const { todayString, yesterdayString, formatDateInTimeZone } = require('../utils/businessDate');
const { periodAt, inProjectPeriod } = require('../utils/projectPeriod');
const { withProjectCycles } = require('./projectCycleService');
const { projectProgressText } = require('../utils/projectManagement');
const { getQuarterTimeProgress } = require('../utils/timeProgress');
const { summarizeGmvRollup } = require('./weeklyReportService');
const { isProfitIndicator, isDeptInGmvTotal } = require('../utils/gmvComposition');
const { attachRankFlags } = require('./asoCalcService');
const { projectWhere, scopeFromRequest } = require('../utils/projectAnalysisScope');

const number = n => Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
const sum = (rows, key) => rows.reduce((n, row) => n + Number(row[key] || 0), 0);
const permissionDenied = '当前账号无权查询这项数据，请联系管理员核对权限或数据范围。';

// POPO 没有 HTTP 响应对象。仅 next() 代表通过，拒绝响应或配置异常都不能回退到全量范围。
async function allowed(req, middleware) {
  let passed = false;
  const res = { status() { return this; }, json() {} };
  await middleware(req, res, () => { passed = true; });
  return passed;
}

function progress(label, rows, tp, aggregate) {
  if (!rows.length) return label + '　暂无数据';
  const units = new Set(rows.map(r => r.unit || '万元'));
  if (units.size !== 1) return label + '　单位不一致，暂不汇总';
  const unit = [...units][0];
  const actual = aggregate?.actual ?? sum(rows, 'actual');
  const target = aggregate?.target ?? sum(rows, 'target');
  const title = label + '　' + number(actual) + unit;
  if (!(target > 0)) return title + ' · 暂无有效目标';
  const pct = actual / target * 100;
  const diff = Number((pct - tp).toFixed(1));
  return title + ' / ' + number(target) + unit + '\n完成 ' + number(pct) + '% · ' +
    (diff === 0 ? '与时间进度持平' : (diff > 0 ? '领先 ' : '落后 ') + number(Math.abs(diff)) + ' 个百分点');
}

async function overview(req) {
  const { year, quarter } = periodAt();
  const rows = await Kpi.findAll({ where: { ...req.dataScope.where, year, quarter },
    attributes: ['dept_id', 'indicator_name', 'actual', 'target', 'unit'], raw: true });
  const companyView = req.dataScope.type === 'all';
  const gmv = rows.filter(r => r.indicator_name === 'GMV' && (!companyView || isDeptInGmvTotal(r.dept_id)));
  const tp = getQuarterTimeProgress(quarter, year);
  return ['【' + year + ' ' + quarter + ' 经营进度】' + (companyView ? '部门大盘' : '本部门'),
    '时间进度 ' + number(tp) + '%', '',
    progress('GMV', gmv, tp, summarizeGmvRollup(rows, { companyView })), '',
    progress('净利润', rows.filter(r => isProfitIndicator(r.indicator_name)), tp)].join('\n');
}

async function projects(req, { keyword, filter }) {
  const { year, quarter } = periodAt();
  const baseScope = projectWhere(scopeFromRequest(req));
  let where;
  if (keyword) {
    // INSTR / STRPOS 按字面匹配，% 和 _ 不能把查询扩大为全表。
    const contains = sequelize.getDialect() === 'postgres' ? 'STRPOS' : 'INSTR';
    where = { [Op.and]: [baseScope, sqWhere(fn(contains, fn('LOWER', col('name')),
      keyword.toLowerCase()), { [Op.gt]: 0 })] };
  } else {
    where = inProjectPeriod({ ...baseScope, status: { [Op.ne]: '完成' } }, quarter, year);
  }
  const rows = await Project.findAll({ where, raw: true, order: [['updated_at', keyword ? 'DESC' : 'ASC']],
    ...(keyword ? { limit: 9 } : {}),
    attributes: ['id', 'name', 'status', 'management_mode', 'progress_pct', 'next_action', 'next_week_focus',
      'owner_name', 'block_reason', 'risk_desc', 'updated_at', 'year', 'quarter'] });
  const decorated = await withProjectCycles(rows, { year, quarter });
  const staleBefore = Date.now() - 3 * 86400000;
  const matches = decorated.filter(p => {
    if (keyword) return true;
    const stale = new Date(p.updated_at).getTime() < staleBefore;
    const risk = ['风险', '阻塞中'].includes(p.status) || ['需关注', '阻塞中'].includes(p.operating_status);
    if (filter === 'blocked') return p.status === '阻塞中' || p.operating_status === '阻塞中';
    if (filter === 'risk') return risk;
    if (filter === 'stale') return stale;
    return risk || stale;
  });
  const heading = keyword ? '项目检索' : ({ risk: '风险项目', blocked: '阻塞项目', stale: '超过 3 天未更新' }[filter] || '今日待办 · 风险或超过 3 天未更新');
  if (!matches.length) return '【' + heading + '】\n当前可见范围内没有匹配项目。';
  const lines = matches.slice(0, 8).map((p, i) => {
    const states = new Set([p.status, p.operating_status].filter(Boolean));
    if (!keyword && new Date(p.updated_at).getTime() < staleBefore) states.add('待更新');
    const state = [...states].join(' · ');
    return [i + 1 + '. ' + p.name + '　' + state, projectProgressText(p) + ' · ' + p.owner_name,
      '下一步　' + (p.next_action || p.next_week_focus || '待补充'),
      '更新于 ' + formatDateInTimeZone(p.updated_at)].join('\n');
  });
  if (matches.length > 8) lines.push(keyword ? '仅列最近更新的 8 项，可用更完整的项目名查询。' : '另有 ' + (matches.length - 8) + ' 项，请在系统查看。');
  return '【' + heading + '】\n' + lines.join('\n\n');
}

async function cps(req) {
  const day = yesterdayString();
  const { where, countOnly } = req.dataScope;
  const attributes = ['new_sign_count', 'renewal_count', 'new_refund_count', 'renewal_refund_count', 'after_sale_refund_count'];
  if (!countOnly) attributes.push('actual_amount');
  const [rows, open] = await Promise.all([
    CpsDailyMetric.findAll({ where: { ...where, stat_date: day }, attributes, raw: true }),
    CpsAlertEvent.count({ where: { ...where, status: 'open' } }),
  ]);
  const lines = ['【昨日 CPS】' + day];
  if (!rows.length) lines.push('昨日暂无流水');
  else {
    if (!countOnly) lines.push('实收　' + number(sum(rows, 'actual_amount')) + ' 元');
    lines.push('新签 ' + number(sum(rows, 'new_sign_count')) + ' 单 · 续费 ' + number(sum(rows, 'renewal_count')) + ' 单',
      '签约退款 ' + number(sum(rows, 'new_refund_count') + sum(rows, 'renewal_refund_count')) + ' 单 · 售后退款 ' + number(sum(rows, 'after_sale_refund_count')) + ' 单');
  }
  // 不把预警标题里可能出现的金额、产品和跨渠道比较值转发给外部账号。
  lines.push('未处理预警　' + open + ' 条');
  return lines.join('\n');
}

async function aso() {
  const latest = await AsoDailyKeywordMetric.findOne({ attributes: ['stat_date'], raw: true,
    where: { stat_date: { [Op.lte]: todayString() } }, order: [['stat_date', 'DESC']] });
  if (!latest) return '【ASO】暂无关键词日报。';
  const rows = await AsoDailyKeywordMetric.findAll({ where: { stat_date: latest.stat_date },
    attributes: ['keyword_id', 'today_volume', 'current_rank'], raw: true });
  if (!rows.length) return '【ASO】暂无关键词日报。';
  const ranked = rows.filter(r => r.current_rank > 0).sort((a, b) => a.current_rank - b.current_rank);
  const top = ranked.slice(0, 5);
  const words = await AsoKeyword.findAll({ where: { id: { [Op.in]: top.map(r => r.keyword_id) } },
    attributes: ['id', 'keyword'], raw: true });
  const names = new Map(words.map(w => [w.id, w.keyword]));
  const t3 = ranked.filter(r => attachRankFlags(r.current_rank).is_t3).length;
  return ['【ASO 关键词】' + latest.stat_date, 'T3 到榜率　' + number(100 * t3 / rows.length) + '%（' + t3 + '/' + rows.length + '）',
    '总量级　' + number(sum(rows, 'today_volume')), ...top.map(r => '第 ' + r.current_rank + ' 名　' + (names.get(r.keyword_id) || '未命名关键词'))].join('\n');
}

async function forecast(req) {
  const where = req.deptFilter ? { scope_type: 'dept', scope_id: req.deptFilter } : {};
  const [result, open] = await Promise.all([
    require('./dashboardForecastService').getForecast({ deptFilter: req.deptFilter }),
    ForecastAlertEvent.count({ where: { ...where, status: 'open' } }),
  ]);
  const lines = ['【全年预计收官】' + periodAt().year];
  for (const name of ['GMV', '净利润']) {
    const item = result.indicators?.find(i => i.name === name);
    const horizon = item?.horizons?.find(h => h.key === 'full_year');
    const value = horizon?.state === 'insufficient' ? null : horizon?.p50;
    lines.push(name + '　' + (value == null ? '暂无可靠预测' : number(value) + (item.unit || '万元')));
  }
  return [...lines, '未确认预测告警　' + open + ' 条'].join('\n');
}

async function weekly(req) {
  const visible = await require('../controllers/weeklyReportController').latestVisibleReport(req);
  if (!visible?.report) return '暂无可见周报。';
  const { report, visibleContent } = visible;
  const summary = visibleContent?.week_conclusion || '本期暂无经营摘要。';
  return ['【增长业务周报 · 第 ' + report.id + ' 期】', report.week_start + ' — ' + report.week_end, '', summary].join('\n');
}

const handlers = {
  overview: ['dashboard.read', 'kpi', overview],
  projects: ['project.read', 'project', projects],
  cps: ['cps.read', 'cps_metric', cps],
  aso: ['aso.read', null, aso],
  forecast: ['dashboard.read', 'dashboard', forecast],
  weekly: ['weekly_report.read', 'weekly_report', weekly],
};

async function query(req, intent) {
  const [permission, resource, handler] = handlers[intent.name];
  if (!await allowed(req, requirePermission(permission))) return permissionDenied;
  if (resource && !await allowed(req, applyDataScope(resource))) return permissionDenied;
  return handler(req, intent);
}

module.exports = { allowed, permissionDenied, query };
