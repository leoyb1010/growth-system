const { Kpi, Department } = require('../models');
const { formatDateInTimeZone } = require('../utils/businessDate');
const { getKpiActualsAtMany } = require('./kpiHistoryService');
const { DEPT_TOTAL_EXTRA_INDICATORS, isDeptInGmvTotal, isProfitIndicator } = require('../utils/gmvComposition');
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
  const indicatorNames = [...new Set(live
    .filter((k) => k.indicator_name !== 'GMV' && !isProfitIndicator(k.indicator_name))
    .map((k) => k.indicator_name))];
  const gmvDeptIds = [...new Set(live
    .filter((k) => k.indicator_name === 'GMV' && teamIds.has(k.dept_id))
    .map((k) => k.dept_id))];
  indicatorNames.forEach((name) => { byIndicator[name] = []; });
  gmvDeptIds.forEach((id) => { byDeptGmv[id] = []; });

  // 一次回放全部时点（审计 R4 P1-12）：原来每个点都各查一遍 kpis + audit_logs，
  // 8 个点 = 16 条重复查询；现在 Kpi 1 条 + AuditLog 1 条，内存切日志回放。
  const actualsByPoint = await getKpiActualsAtMany(points, filter);
  const sumRows = (subset) => {
    if (!subset.length) return null;
    if (subset.some((r) => r.actual == null)) return null; // 任一项历史不可恢复 → 该点缺失，不画成 0
    return Math.round(subset.reduce((s, r) => s + r.actual, 0) * 100) / 100;
  };

  for (let pi = 0; pi < points.length; pi += 1) {
    const at = points[pi];
    const actuals = actualsByPoint[pi];
    const isLast = pi === points.length - 1;
    // 用当时的 actual 重建同口径行，target 用当前值（目标改动不影响"实际走势"这条线）
    const rows = live.map((k) => {
      let actual;
      if (isLast) {
        // The final point includes later corrections, matching the selected-period cards.
        // Earlier points remain the actual audited observation values.
        actual = Number(k.actual) || 0;
      } else {
        const v = actuals ? actuals.get(k.id) : null;
        actual = v === null || v === undefined ? null : Number(v);
      }
      return {
        dept_id: k.dept_id,
        indicator_name: k.indicator_name,
        target: Number(k.target) || 0,
        actual,
      };
    });

    // 只认汇总行「GMV」，不能用 includes('GMV')——那会把「学习会员GMV」这类拆分行重复计入
    const gmvParts = rows.filter((r) => (
      (r.indicator_name === 'GMV'
        && teamIds.has(r.dept_id)
        && (deptId ? true : isDeptInGmvTotal(r.dept_id)))
      || (!deptId && DEPT_TOTAL_EXTRA_INDICATORS.includes(String(r.indicator_name)))
    ));
    gmv.push(gmvParts.length ? sumRows(gmvParts) : 0);

    const profitRows = rows.filter((r) => isProfitIndicator(r.indicator_name));
    profit.push(profitRows.length ? sumRows(profitRows) : 0);

    indicatorNames.forEach((name) => {
      byIndicator[name].push(sumRows(rows.filter((r) => r.indicator_name === name)));
    });
    gmvDeptIds.forEach((id) => {
      byDeptGmv[id].push(sumRows(rows.filter((r) => r.indicator_name === 'GMV' && r.dept_id === id)));
    });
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
