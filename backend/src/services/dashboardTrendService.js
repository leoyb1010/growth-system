const { Kpi, Department } = require('../models');
const { getKpiActualsAsOf } = require('./kpiHistoryService');
const { sumExtraGmvIndicators, isDeptInGmvTotal, isProfitIndicator } = require('../utils/gmvComposition');
const { isArchivedIndicator } = require('../utils/indicatorLifecycle');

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

async function getDashboardTrend({ weeks = 8, year, quarter, deptId = null, mode = 'quarter' } = {}) {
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
    attributes: ['id', 'dept_id', 'indicator_name', 'target'],
    raw: true,
  });
  const live = kpis.filter((k) => !isArchivedIndicator(k.indicator_name));
  if (!live.length) return { points: [], gmv: [], profit: [] };

  const points = weekEndPoints(weeks);
  const filter = { year };
  if (mode !== 'year' && quarter) filter.quarter = quarter;

  const gmv = [];
  const profit = [];
  for (const at of points) {
    // eslint-disable-next-line no-await-in-loop
    const actuals = await getKpiActualsAsOf(at, filter);
    // 用当时的 actual 重建同口径行，target 用当前值（目标改动不影响"实际走势"这条线）
    const rows = live.map((k) => ({
      dept_id: k.dept_id,
      indicator_name: k.indicator_name,
      target: Number(k.target) || 0,
      actual: Number(actuals.get(k.id)) || 0,
    }));

    // 只认汇总行「GMV」，不能用 includes('GMV')——那会把「学习会员GMV」这类拆分行重复计入
    const extra = sumExtraGmvIndicators(rows);
    const deptGmv = rows
      .filter((r) => r.indicator_name === 'GMV'
        && teamIds.has(r.dept_id)
        && isDeptInGmvTotal(r.dept_id))
      .reduce((s, r) => s + r.actual, 0);
    gmv.push(Math.round((deptGmv + (extra.actual || 0)) * 100) / 100);

    const p = rows
      .filter((r) => isProfitIndicator(r.indicator_name))
      .reduce((s, r) => s + r.actual, 0);
    profit.push(Math.round(p * 100) / 100);
  }

  return {
    points: points.map((d) => d.toISOString().slice(0, 10)),
    gmv,
    profit,
    // 末点是未走完的周期，前端据此画空心点、标「至今」
    partial_last: true,
  };
}

module.exports = { getDashboardTrend, weekEndPoints };
