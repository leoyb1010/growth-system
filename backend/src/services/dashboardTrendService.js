const { Kpi, Department } = require('../models');
const { formatDateInTimeZone } = require('../utils/businessDate');
const { getKpiActualsAsOf } = require('./kpiHistoryService');
const { sumExtraGmvIndicators, isDeptInGmvTotal, isProfitIndicator } = require('../utils/gmvComposition');
const { isArchivedIndicator } = require('../utils/indicatorLifecycle');
const { resolveReportingPeriod } = require('../utils/reportingPeriod');

/**
 * 主控台走势
 * ------------------------------------------------------------------
 * 指标带里每格要一条走势线。历史值不从周报快照取——周报是"当时怎么写的"，
 * 会被事后编辑；这里用 audit_logs 逐时点回放 kpis.actual，取到的是"当时的真值"，
 * 与经营预测里的历史值同源，两处对得上。
 *
 * 聚合口径必须与 dashboardController.getDashboard 完全一致，否则走势线的终点
 * 会和上方大数字对不上：
 *   部门 GMV 总计 = 计入总计的部门 GMV 之和 + 额外指标（gmvComposition 配置）
 *   部门利润总计 = 范围内全部含「利润」的指标之和（净利润可能挂在管理部门名下）
 * 已归档指标一律排除，与全站一致。
 */

/** 取最近 N 个自然周的周日 23:59:59（含本周，最后一个点是"至今"） */
function weekEndPoints(count, now = new Date()) {
  const pts = [];
  const cur = new Date(now);
  // 本周日
  const toSunday = 7 - (cur.getDay() === 0 ? 7 : cur.getDay());
  cur.setDate(cur.getDate() + toSunday);
  cur.setHours(23, 59, 59, 999);
  for (let i = 0; i < count; i += 1) {
    const d = new Date(cur);
    d.setDate(d.getDate() - i * 7);
    pts.unshift(d);
  }
  // 未来时点没有意义：末点收敛到此刻，标记为"至今"
  const last = pts[pts.length - 1];
  if (last > now) pts[pts.length - 1] = new Date(now);
  return pts;
}

async function getDashboardTrend({ weeks = 8, year, quarter, deptId = null, mode = 'quarter', now = new Date() } = {}) {
  const period = resolveReportingPeriod({ year, quarter, mode }, now);
  year = period.year;
  quarter = period.quarter;
  const meta = { year, quarter, mode, partial_last: period.isCurrent, last_point_basis: 'latest_recorded_period_value' };
  if (period.isFuture) return { ...meta, points: [], gmv: [], profit: [] };
  const where = { year };
  if (mode !== 'year' && quarter) where.quarter = quarter;
  if (deptId) where.dept_id = deptId;

  // 部门 GMV 只认 type='team' 的部门（与 getDashboard 一致：管理部门不出独立 GMV 卡）
  const deptWhere = { type: 'team' };
  if (deptId) deptWhere.id = deptId;
  const teams = await Department.findAll({ where: deptWhere, attributes: ['id'], raw: true });
  const teamIds = new Set(teams.map((d) => d.id));

  const kpis = await Kpi.findAll({
    where,
    attributes: ['id', 'dept_id', 'indicator_name', 'target', 'actual'],
    raw: true,
  });
  const live = kpis.filter((k) => !isArchivedIndicator(k.indicator_name));
  if (!live.length) return { ...meta, points: [], gmv: [], profit: [] };

  const points = weekEndPoints(weeks, period.asOf).filter(at => at >= period.start);
  const filter = { year };
  if (mode !== 'year' && quarter) filter.quarter = quarter;

  const gmv = [];
  const profit = [];
  // 驾驶舱业务指标带（2026-09-05）：同一次回放顺手给出
  //   by_indicator[指标名] —— 拆分行（CPS GMV / 学习会员GMV / 私域（语培）GMV…）各自的走势，
  //   by_dept_gmv[dept_id] —— 各部门「GMV」汇总行的走势。
  // 口径与 getDashboard 的 business_cards / dept_cards 一致（同名多行求和），末点同样是"至今"。
  const byIndicator = {};
  const byDeptGmv = {};
  for (const at of points) {
    // eslint-disable-next-line no-await-in-loop
    const actuals = await getKpiActualsAsOf(at, filter);
    // 用当时的 actual 重建同口径行，target 用当前值（目标改动不影响"实际走势"这条线）
    const rows = live.map((k) => ({
      dept_id: k.dept_id,
      indicator_name: k.indicator_name,
      target: Number(k.target) || 0,
      // The final point includes later corrections, matching the selected-period
      // cards. Earlier points remain the actual audited observation values.
      actual: at === points[points.length - 1] ? Number(k.actual) || 0 : Number(actuals.get(k.id)) || 0,
    }));

    // 只认汇总行「GMV」，不能用 includes('GMV')——那会把「学习会员GMV」这类拆分行重复计入
    const extra = deptId ? { actual: 0 } : sumExtraGmvIndicators(rows);
    const deptGmv = rows
      .filter((r) => r.indicator_name === 'GMV'
        && teamIds.has(r.dept_id)
        && (deptId ? true : isDeptInGmvTotal(r.dept_id)))
      .reduce((s, r) => s + r.actual, 0);
    gmv.push(Math.round((deptGmv + (extra.actual || 0)) * 100) / 100);

    const p = rows
      .filter((r) => isProfitIndicator(r.indicator_name))
      .reduce((s, r) => s + r.actual, 0);
    profit.push(Math.round(p * 100) / 100);

    const indSum = {};
    const deptSum = {};
    rows.forEach((r) => {
      if (r.indicator_name === 'GMV') {
        if (teamIds.has(r.dept_id)) deptSum[r.dept_id] = (deptSum[r.dept_id] || 0) + r.actual;
        return;
      }
      if (isProfitIndicator(r.indicator_name)) return;
      indSum[r.indicator_name] = (indSum[r.indicator_name] || 0) + r.actual;
    });
    Object.keys(indSum).forEach((name) => { (byIndicator[name] = byIndicator[name] || []).push(Math.round(indSum[name] * 100) / 100); });
    Object.keys(deptSum).forEach((id) => { (byDeptGmv[id] = byDeptGmv[id] || []).push(Math.round(deptSum[id] * 100) / 100); });
  }

  return {
    ...meta,
    // 末点是「此刻」，按 UTC 切日期会在 0–8 点显示成昨天（2026-09-11 审计）
    points: points.map((d) => formatDateInTimeZone(d)),
    gmv,
    profit,
    by_indicator: byIndicator,
    by_dept_gmv: byDeptGmv,
    // 末点是未走完的周期，前端据此画空心点、标「至今」
    partial_last: period.isCurrent,
  };
}

module.exports = { getDashboardTrend, weekEndPoints };
