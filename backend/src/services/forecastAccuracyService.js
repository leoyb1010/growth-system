/**
 * 预测准确率回测（滚动 MAPE）：
 * 已完结季度内的每份快照 p50_quarter vs 该季度最终实际 → APE，按季平均得 MAPE。
 * 快照自 2026-08 起积累，首个可回测季度为 2026 Q3 完结后——在此之前一切返回"无数据"。
 *
 * 两个用途：
 *  1. GET /forecast/accuracy 展示（预测页"历史准确率"）
 *  2. getCalibration 供预测引擎动态放缩全年不确定带宽（6h 进程内缓存,查询失败返回 null 不阻塞）
 *
 * 口径：company+GMV 的"实际"按 2026-08-07 目标公式（拓展组 GMV + 学习会员GMV）计算，
 * 与快照生成时的公司级聚合口径一致；cps scope 的实际不在 Kpi 表，暂不回测。
 */
const { Op } = require('sequelize');
const { ForecastSnapshot, Kpi } = require('../models');
const { isDeptInGmvTotal, DEPT_TOTAL_EXTRA_INDICATORS } = require('../utils/gmvComposition');

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];
const CALIB_TTL_MS = 6 * 60 * 60 * 1000;
const calibCache = new Map(); // key → { at, value: {mape_pct, samples} | null }

function num(v) { return Number(v) || 0; }
function round2(v) { return Math.round(num(v) * 100) / 100; }

function quarterRange(quarter, year) {
  const qi = QUARTERS.indexOf(quarter);
  const start = new Date(Date.UTC(year, qi * 3, 1));
  const end = new Date(Date.UTC(year, qi * 3 + 3, 0));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

function isQuarterCompleted(quarter, year, now = new Date()) {
  const { end } = quarterRange(quarter, year);
  return new Date(`${end}T23:59:59Z`) < now;
}

/** 某季度该 scope+indicator 的最终实际（与快照聚合口径一致） */
async function actualFor({ scope_type, scope_id, indicator, quarter, year }) {
  if (scope_type === 'cps') return null; // CPS 实收不在 Kpi 表
  const where = { year, quarter };
  if (scope_type === 'dept') where.dept_id = scope_id;
  const rows = await Kpi.findAll({ where, attributes: ['indicator_name', 'dept_id', 'actual'], raw: true });

  if (scope_type === 'company' && indicator === 'GMV') {
    // 公司级 GMV 目标公式：拓展组 GMV + 学习会员GMV（运营组移出）
    let sum = 0;
    for (const r of rows) {
      if (r.indicator_name === 'GMV' && isDeptInGmvTotal(r.dept_id)) sum += num(r.actual);
      if (DEPT_TOTAL_EXTRA_INDICATORS.includes(r.indicator_name)) sum += num(r.actual);
    }
    return sum;
  }
  const matched = rows.filter((r) => r.indicator_name === indicator);
  if (!matched.length) return null;
  return matched.reduce((s, r) => s + num(r.actual), 0);
}

/**
 * 回测某 scope+indicator 在指定年份的准确率。
 * @returns {Promise<{quarters:Array, overall_mape_pct:number|null, samples:number}>}
 */
async function getAccuracy({ scope_type = 'company', scope_id = 0, indicator, year }) {
  const y = Number(year) || new Date().getFullYear();
  const out = { scope_type, scope_id, indicator, year: y, quarters: [], overall_mape_pct: null, samples: 0 };
  if (!indicator) return out;

  for (const q of QUARTERS) {
    if (!isQuarterCompleted(q, y)) continue;
    const { start, end } = quarterRange(q, y);
    const snaps = await ForecastSnapshot.findAll({
      where: { scope_type, scope_id, indicator, snapshot_date: { [Op.between]: [start, end] } },
      attributes: ['snapshot_date', 'p50_quarter'],
      raw: true,
    });
    const valid = snaps.filter((s) => s.p50_quarter != null);
    if (!valid.length) continue;
    const actual = await actualFor({ scope_type, scope_id, indicator, quarter: q, year: y });
    if (!(actual > 0)) continue;
    const apes = valid.map((s) => Math.abs(num(s.p50_quarter) - actual) / actual);
    const mape = apes.reduce((s, v) => s + v, 0) / apes.length;
    out.quarters.push({ quarter: q, actual: round2(actual), mape_pct: round2(mape * 100), samples: valid.length });
    out.samples += valid.length;
  }
  if (out.quarters.length) {
    const w = out.quarters.reduce((s, q) => s + q.mape_pct * q.samples, 0);
    out.overall_mape_pct = round2(w / out.samples);
  }
  return out;
}

/**
 * 校准值（供预测引擎放缩带宽）：样本≥3 才生效；6h 缓存；任何失败返回 null。
 */
async function getCalibration({ scope_type = 'company', scope_id = 0, indicator, year }) {
  const key = `${scope_type}|${scope_id}|${indicator}|${year}`;
  const hit = calibCache.get(key);
  if (hit && Date.now() - hit.at < CALIB_TTL_MS) return hit.value;
  try {
    const acc = await getAccuracy({ scope_type, scope_id, indicator, year });
    const value = acc.overall_mape_pct != null && acc.samples >= 3
      ? { mape_pct: acc.overall_mape_pct, samples: acc.samples }
      : null;
    calibCache.set(key, { at: Date.now(), value });
    return value;
  } catch (e) {
    calibCache.set(key, { at: Date.now(), value: null });
    return null;
  }
}

module.exports = { getAccuracy, getCalibration, _internal: { actualFor, quarterRange, isQuarterCompleted, calibCache } };
