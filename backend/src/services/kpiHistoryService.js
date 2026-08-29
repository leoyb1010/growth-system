/**
 * KPI 历史值还原（环比数据源）
 * ------------------------------------------------------------------
 * 背景：kpis 表存的是「季度累计」单行，每次录入直接覆盖 actual，没有时间序列。
 * 周报的「本周新增」此前靠【上一份周报的快照】做差，问题很大：
 *   · 漏发一周 → 差值实际跨了两周，却仍标成「较上周」，环比被放大；
 *   · 一周内重复生成 / 历史脏数据(14 天跨度、重复周) → 基线取错；
 *   · 跨季度直接没有环比；
 *   · 报告被删或重建 → 历史环比全部失真。
 *
 * 现改为【从数据还原】：audit_logs 完整记录了每次 KPI 修改的 old_values/new_values，
 * 以当前值为起点向前回放，即可还原任意时点的 actual。环比 = 周末值 − 周初值，
 * 与「有没有生成过上一份周报」彻底解耦。
 *
 * 无法判定时一律返回 null（周报显示「—」），绝不拿别的数顶替。
 */

const { Op } = require('sequelize');
const { Kpi, AuditLog } = require('../models');

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function parseValues(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

/**
 * 还原指定时刻各 KPI 的 actual。
 * 做法：取当前值 → 把「该时刻之后」发生的修改按时间倒序逐条回退（用 old_values 覆盖）。
 *
 * @param {Date} asOf      时间点（该时刻及之前的修改都算已发生）
 * @param {object} filter  { year, quarter } 可选，缩小范围
 * @returns {Promise<Map<number, number|null>>} kpi_id → 该时刻的 actual（null = 当时不存在/无法判定）
 */
async function getKpiActualsAsOf(asOf, filter = {}) {
  const where = { };
  if (filter.year) where.year = filter.year;
  if (filter.quarter) where.quarter = filter.quarter;
  if (filter.dept_id) where.dept_id = filter.dept_id;

  const kpis = await Kpi.findAll({ where, attributes: ['id', 'actual'], raw: true });
  const result = new Map();
  kpis.forEach(k => result.set(k.id, num(k.actual)));
  if (!kpis.length) return result;

  // 回放窗口守卫：audit_logs 只保留 365 天（cronService 每日清理）。asOf 落在
  // 保留窗之外时，(asOf, now-365d] 之间的修改可能已被裁掉——回放会跳过被裁段、
  // 把较新的 old_values 当成当时值，静默给出错数。按本文件「还原不出来一律 null」
  // 的承诺，这种时点全部返回 null（审计遗留 19，2027-04 后会实际触发）。
  const RETENTION_DAYS = 365;
  const horizon = new Date(Date.now() - (RETENTION_DAYS - 1) * 86400000);
  if (asOf < horizon) {
    const out = new Map();
    kpis.forEach(k => out.set(k.id, null));
    return out;
  }

  const ids = kpis.map(k => k.id);
  // 该时刻之后的全部变更，按时间倒序回放
  const logs = await AuditLog.findAll({
    where: {
      table_name: 'kpis',
      record_id: { [Op.in]: ids },
      created_at: { [Op.gt]: asOf },
    },
    order: [['created_at', 'DESC'], ['id', 'DESC']],
    attributes: ['record_id', 'action', 'old_values'],
    raw: true,
  });

  for (const log of logs) {
    const id = Number(log.record_id);
    if (!result.has(id)) continue;
    if (log.action === 'create') {
      // 该时刻之后才创建 → 当时这条指标并不存在
      result.set(id, null);
      continue;
    }
    const oldVals = parseValues(log.old_values);
    if (!oldVals) continue;                       // 日志缺失 → 保持当前推算值，不猜
    result.set(id, num(oldVals.actual));
  }
  return result;
}

/**
 * 计算某一周内各 KPI 的增量（本周新增）。
 * 增量 = 周结束时刻的值 − 周开始时刻的值，纯粹来自数据，与周报生成历史无关。
 *
 * @param {string} weekStart 'YYYY-MM-DD'
 * @param {string} weekEnd   'YYYY-MM-DD'
 * @param {object} filter    { year, quarter }
 * @returns {Promise<Map<number, {start:number|null, end:number|null, delta:number|null}>>}
 */
async function getKpiWeeklyDeltas(weekStart, weekEnd, filter = {}) {
  // 周开始 00:00:00 之前 = 上周末状态；周结束当天 23:59:59 = 本周末状态
  const startAt = new Date(`${weekStart}T00:00:00`);
  const endAt = new Date(`${weekEnd}T23:59:59`);

  const [atStart, atEnd] = await Promise.all([
    getKpiActualsAsOf(startAt, filter),
    getKpiActualsAsOf(endAt, filter),
  ]);

  const out = new Map();
  for (const [id, endVal] of atEnd) {
    const startVal = atStart.get(id);
    // 任一端不可判定 → 不给环比（显示「—」），不编造
    const delta = (startVal === null || startVal === undefined || endVal === null || endVal === undefined)
      ? null
      : Math.round((endVal - startVal) * 100) / 100;
    out.set(id, { start: startVal ?? null, end: endVal ?? null, delta });
  }
  return out;
}

module.exports = { getKpiActualsAsOf, getKpiWeeklyDeltas };
