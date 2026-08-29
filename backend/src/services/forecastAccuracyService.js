/**
 * 预测准确率回测（滚动 MAPE）：
 * 已完结季度内的每份快照 p50_quarter vs 该季度最终实际 → APE，按季平均得 MAPE。
 * 快照自 2026-08 起积累，首个可回测季度为 2026 Q3 完结后——在此之前一切返回"无数据"。
 *
 * 两个用途：
 *  1. GET /forecast/accuracy 展示（预测页"历史准确率"）
 *  2. getCalibration 供预测引擎动态放缩全年不确定带宽（6h 进程内缓存,查询失败返回 null 不阻塞）
 *
 * 口径：company+GMV 的"实际"按现行业务公式（拓展组 GMV + 私域组 GMV）计算，
 * 与快照生成时的公司级聚合口径一致；cps scope 的实际不在 Kpi 表，暂不回测。
 * 因此只有与该 actual 同口径（同 model_version）的快照才可入样，跨版本快照一律剔除。
 */
const { Op } = require('sequelize');
const { ForecastSnapshot, Kpi } = require('../models');
const { isDeptInGmvTotal, DEPT_TOTAL_EXTRA_INDICATORS } = require('../utils/gmvComposition');

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];
const CALIB_TTL_MS = 6 * 60 * 60 * 1000;
const MIN_CALIB_SAMPLES = 3; // 少于此样本量不参与带宽校准（薄样本的 MAPE 是噪声）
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
    // 公司级 GMV 口径：拓展组 GMV + 私域组 GMV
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
 * 该 scope+indicator 的现行口径版本 = 最近一份快照的 model_version。
 * 快照服务不导出 MODEL_VERSION，且历史快照本就带版本号，取最新一份即"现行口径"的单一判据。
 */
async function currentModelVersion({ scope_type, scope_id, indicator }) {
  const row = await ForecastSnapshot.findOne({
    where: { scope_type, scope_id, indicator },
    attributes: ['model_version'],
    order: [['snapshot_date', 'DESC'], ['id', 'DESC']],
    raw: true,
  });
  return row ? row.model_version || null : null;
}

/**
 * 回测某 scope+indicator 在指定年份的准确率。
 * @returns {Promise<{quarters:Array, overall_mape_pct:number|null, samples:number}>}
 */
async function getAccuracy({ scope_type = 'company', scope_id = 0, indicator, year }) {
  const y = Number(year) || new Date().getFullYear();
  const out = {
    scope_type, scope_id, indicator, year: y,
    quarters: [], overall_mape_pct: null, samples: 0,
    model_version: null, excluded_samples: 0, insufficient_samples: true,
  };
  if (!indicator) return out;

  // 口径护栏：actual 按现行业务公式算，只有同 model_version 的快照才与它可比。
  // 旧口径快照（如 v3 的公司 GMV 还含学习会员）混进来会系统性抬高 MAPE，
  // 再经 getCalibration → 全年带宽 0.8×MAPE 放大，P25/P75 与达成概率一起失真。
  const version = await currentModelVersion({ scope_type, scope_id, indicator });
  out.model_version = version;

  for (const q of QUARTERS) {
    if (!isQuarterCompleted(q, y)) continue;
    const { start, end } = quarterRange(q, y);
    const snaps = await ForecastSnapshot.findAll({
      where: { scope_type, scope_id, indicator, snapshot_date: { [Op.between]: [start, end] } },
      attributes: ['snapshot_date', 'p50_quarter', 'model_version'],
      raw: true,
    });
    const sameVersion = version ? snaps.filter((s) => s.model_version === version) : snaps;
    out.excluded_samples += snaps.length - sameVersion.length;
    const valid = sameVersion.filter((s) => s.p50_quarter != null);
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
  // 显式降级标记：过滤掉旧口径后样本可能不够，调用方（校准/前端）据此回退而不是照单全收
  out.insufficient_samples = out.samples < MIN_CALIB_SAMPLES;
  return out;
}

/**
 * 校准值（供预测引擎放缩带宽）：现行口径样本≥MIN_CALIB_SAMPLES 才生效；6h 缓存；任何失败返回 null。
 * 返回 null 即降级——预测引擎回落到基础带宽，好过用跨口径/薄样本的脏 MAPE 把区间撑开。
 */
async function getCalibration({ scope_type = 'company', scope_id = 0, indicator, year }) {
  const key = `${scope_type}|${scope_id}|${indicator}|${year}`;
  const hit = calibCache.get(key);
  if (hit && Date.now() - hit.at < CALIB_TTL_MS) return hit.value;
  try {
    const acc = await getAccuracy({ scope_type, scope_id, indicator, year });
    const value = acc.overall_mape_pct != null && !acc.insufficient_samples
      ? { mape_pct: acc.overall_mape_pct, samples: acc.samples, model_version: acc.model_version }
      : null;
    calibCache.set(key, { at: Date.now(), value });
    return value;
  } catch (e) {
    calibCache.set(key, { at: Date.now(), value: null });
    return null;
  }
}

module.exports = {
  getAccuracy,
  getCalibration,
  _internal: { actualFor, quarterRange, isQuarterCompleted, currentModelVersion, calibCache, MIN_CALIB_SAMPLES },
};
