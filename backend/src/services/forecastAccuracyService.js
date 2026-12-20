/**
 * 预测准确率回测（滚动 MAPE）
 * ------------------------------------------------------------------
 * 拿历史快照里的预测值，与被预测周期的最终实际对账：APE = |p50 − 实际| / 实际。
 *
 * 三个视界都回测（2026-09-03 二期 M-3，此前只回测本季）：
 *   current_quarter  该季度内的每份快照 p50_quarter  vs 该季度最终实际
 *   next_quarter     上一季度内每份快照 horizons[next_quarter].p50 vs 本季最终实际
 *   full_year        该年度内每份快照 p50_year       vs 全年最终实际（需该年已完结）
 *
 * 按「距季末天数」分层（M-3）：>60 / 30–60 / <30。季末的样本天然更准，
 * 混在一起算的总 MAPE 会被它们拉低，再拿去校准区间就会把季初的区间收得过窄。
 *
 * 跨年不重置（M-3）：从锚定年份往前数 LOOKBACK_QUARTERS 个自然季度，跨年照常入样。
 *
 * 口径护栏：只有与「最终实际」同**聚合口径**的快照才可比。判据是 model_version 的
 * 「可比世代」（forecastSnapshotService.comparableVersions），不是「等于最新版本」——
 * 后者会在每次 bump 当天把全部历史样本清零（9/2 bump v6，8/19–9/2 的 v5 样本当场全丢）。
 * 公式变化（v6→v7）不影响可比性：那正是回测要衡量的东西；变的是口径才不可比。
 *
 * 两个用途：
 *  1. GET /forecast/accuracy 展示（预测页「历史准确率」小卡）
 *  2. getCalibration 供预测引擎**双向**校准全年区间（6h 进程内缓存，失败返回 null 不阻塞）
 */
const { Op } = require('sequelize');
const { ForecastSnapshot, Kpi } = require('../models');
const { isDeptInGmvTotal, DEPT_TOTAL_EXTRA_INDICATORS, DEPT_TOTAL_INCLUDED_DEPT_IDS } = require('../utils/gmvComposition');
// 惰性引入：forecastSnapshotService → dashboardForecastService → (惰性) 本文件，
// 顶层引入会在某些加载顺序下拿到半成品模块。
const comparableVersions = (v) => require('./forecastSnapshotService').comparableVersions(v);

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];
const CALIB_TTL_MS = 6 * 60 * 60 * 1000;
const MIN_CALIB_SAMPLES = 3;   // 少于此样本量不参与带宽校准（薄样本的 MAPE 是噪声）
const LOOKBACK_QUARTERS = 6;   // 回看的自然季度数（跨年）
const HORIZONS = ['current_quarter', 'next_quarter', 'full_year'];
// 距季末天数分桶：预测视界越远误差越大，混算会掩盖季初的真实不确定性
const BUCKETS = [
  { key: 'far', label: '>60天', min: 61, max: Infinity },
  { key: 'mid', label: '30–60天', min: 30, max: 60 },
  { key: 'near', label: '<30天', min: 0, max: 29 },
];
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

function daysBetween(a, b) {
  return Math.round((new Date(`${String(b).slice(0, 10)}T00:00:00Z`) - new Date(`${String(a).slice(0, 10)}T00:00:00Z`)) / 86400000);
}

/** 前一个自然季度（跨年回退到上一年 Q4） */
function prevQuarterOf(quarter, year) {
  const i = QUARTERS.indexOf(quarter);
  return i > 0 ? { quarter: QUARTERS[i - 1], year } : { quarter: 'Q4', year: year - 1 };
}

/** 锚定年份往前的 LOOKBACK_QUARTERS 个自然季度（新→旧），跨年 */
function recentQuarters(year, count = LOOKBACK_QUARTERS) {
  const out = [];
  let cur = { quarter: 'Q4', year };
  for (let i = 0; i < count + 4; i++) {
    out.push({ ...cur });
    cur = prevQuarterOf(cur.quarter, cur.year);
  }
  return out.slice(0, count + 4);
}

// 单次取齐本次回测需要的 KPI，保留年度完整性检查所需的全部季度（含缺失值）。
async function readKpis({ scope_type, scope_id, indicator }, years) {
  if (!years.length) return [];
  const names = scope_type === 'company' && indicator === 'GMV'
    ? [indicator, ...DEPT_TOTAL_EXTRA_INDICATORS] : [indicator];
  const find = (year) => Kpi.findAll({
    where: { year, ...(scope_type === 'dept' ? { dept_id: scope_id } : {}), indicator_name: names },
    attributes: ['year', 'indicator_name', 'dept_id', 'quarter', 'actual'],
    raw: true, systemBypass: 'forecastAccuracyService：预测回测与准确率对账',
  });
  // 兼容只接受单年份等值条件的旧适配器；Sequelize 下始终只有一次查询。
  if (!Op.in || years.length === 1) {
    const batches = await Promise.all(years.map(async year => (await find(year)).map(row => ({ ...row, year }))));
    return batches.flat();
  }
  return find({ [Op.in]: years });
}

// 保留单期对账入口，批量回测和单期对账共用完全相同的汇总逻辑。
async function actualFor(params) {
  if (params.scope_type === 'cps') return null;
  const rows = await readKpis(params, [params.year]);
  return aggregateActual(params.quarter ? rows.filter(row => row.quarter === params.quarter) : rows, params);
}

function aggregateActual(rows, { scope_type, scope_id, indicator, quarter }) {
  if (!quarter) return completeAnnualActual(rows, { scope_type, scope_id, indicator });

  if (scope_type === 'company' && indicator === 'GMV') {
    // 公司级 GMV 口径：拓展组 GMV + 私域组 GMV（精确 indicator==='GMV'，禁模糊匹配）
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

// Calendar completion is not data completion. Each contributing subject must have
// four finite observations; explicit zero is valid, absence is not zero.
function completeAnnualActual(rows, { scope_type, scope_id, indicator }) {
  const companyGmv = scope_type === 'company' && indicator === 'GMV';
  const matched = rows.filter(r => (scope_type !== 'dept' || Number(r.dept_id) === Number(scope_id))
    && (companyGmv
      ? (r.indicator_name === 'GMV' && isDeptInGmvTotal(r.dept_id)) || DEPT_TOTAL_EXTRA_INDICATORS.includes(r.indicator_name)
      : r.indicator_name === indicator));
  if (!matched.length) return null;
  const groups = new Map();
  for (const r of matched) {
    if (!QUARTERS.includes(r.quarter) || r.actual == null || typeof r.actual === 'boolean'
      || String(r.actual).trim() === '' || !Number.isFinite(Number(r.actual))) return null;
    const key = JSON.stringify([Number(r.dept_id), r.indicator_name]);
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(r.quarter);
  }
  if (companyGmv) {
    // Require even a contributor missing for the entire year, using the canonical config.
    for (const id of DEPT_TOTAL_INCLUDED_DEPT_IDS) {
      if (!groups.has(JSON.stringify([Number(id), 'GMV']))) return null;
    }
    for (const name of DEPT_TOTAL_EXTRA_INDICATORS) {
      if (!matched.some(r => r.indicator_name === name)) return null;
    }
  }
  if ([...groups.values()].some(quarters => quarters.size !== 4)) return null;
  return matched.reduce((sum, r) => sum + Number(r.actual), 0);
}

/**
 * 该 scope+indicator 的现行口径版本 = 最近一份快照的 model_version。
 * 快照服务的 MODEL_VERSION 是「今天会写什么」，历史快照带的才是「当时是什么」，取最新一份即现行口径。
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

// 年度窗口可以比最近六个季度更长；下季预测还需向前多取一个自然季度。
async function loadHistory(scope, targets) {
  const years = [...new Set(targets.map(q => q.year))];
  const kpis = new Map();
  const snapshots = new Map();
  if (targets.length) {
    const oldest = targets[Math.min(targets.length, LOOKBACK_QUARTERS) - 1];
    const prev = prevQuarterOf(oldest.quarter, oldest.year);
    const prevStart = quarterRange(prev.quarter, prev.year).start;
    const yearStart = `${years[years.length - 1]}-01-01`;
    const from = prevStart < yearStart ? prevStart : yearStart;
    const to = quarterRange(targets[0].quarter, targets[0].year).end;
    const [rows, snaps] = await Promise.all([
      readKpis(scope, years),
      ForecastSnapshot.findAll({
        where: { ...scope, snapshot_date: { [Op.between]: [from, to] } },
        attributes: ['snapshot_date', 'p50_quarter', 'p50_year', 'horizons_json', 'model_version'],
        raw: true,
      }),
    ]);
    const index = (map, year, quarter, row) => {
      for (const key of [String(year), `${year}:${quarter}`]) {
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(row);
      }
    };
    for (const row of rows) index(kpis, row.year, row.quarter, row);
    for (const snap of snaps) {
      const date = String(snap.snapshot_date);
      const quarter = QUARTERS[Math.floor((Number(date.slice(5, 7)) - 1) / 3)];
      index(snapshots, date.slice(0, 4), quarter, snap);
    }
  }
  return {
    actual: (year, quarter) => aggregateActual(kpis.get(quarter ? `${year}:${quarter}` : String(year)) || [], { ...scope, quarter }),
    snaps: (year, quarter) => snapshots.get(quarter ? `${year}:${quarter}` : String(year)) || [],
  };
}

function bucketOf(days) {
  return BUCKETS.find((b) => days >= b.min && days <= b.max) || BUCKETS[BUCKETS.length - 1];
}

/** 从快照行取某视界的预测值：本季/全年走列，下季走 horizons_json */
function forecastValueOf(snap, horizon) {
  if (horizon === 'current_quarter') return snap.p50_quarter == null ? null : Number(snap.p50_quarter);
  if (horizon === 'full_year') return snap.p50_year == null ? null : Number(snap.p50_year);
  try {
    const parsed = JSON.parse(snap.horizons_json || '{}');
    const h = (parsed.horizons || []).find((x) => x.key === 'next_quarter');
    // CPS 快照的 horizons 结构是 {baseline:{p50}}，公司/部门是 {p50}
    const v = h ? (h.p50 != null ? h.p50 : h.baseline?.p50) : null;
    return v == null ? null : Number(v);
  } catch (e) { return null; }
}

function summarize(samples) {
  if (!samples.length) return { mape_pct: null, samples: 0, buckets: [] };
  const mape = samples.reduce((s, x) => s + x.ape, 0) / samples.length;
  const buckets = BUCKETS.map((b) => {
    const inB = samples.filter((x) => x.bucket === b.key);
    return {
      key: b.key, label: b.label, samples: inB.length,
      mape_pct: inB.length ? round2((inB.reduce((s, x) => s + x.ape, 0) / inB.length) * 100) : null,
    };
  });
  return { mape_pct: round2(mape * 100), samples: samples.length, buckets };
}

/**
 * 回测某 scope+indicator。
 * @returns {Promise<object>} 顶层字段沿用旧契约（本季视界），另加 by_horizon / buckets。
 */
async function getAccuracy({ scope_type = 'company', scope_id = 0, indicator, year }) {
  const y = Number(year) || new Date().getFullYear();
  const out = {
    scope_type, scope_id, indicator, year: y,
    quarters: [], overall_mape_pct: null, samples: 0, buckets: [],
    model_version: null, comparable_versions: [], excluded_samples: 0, insufficient_samples: true,
    by_horizon: {}, lookback_quarters: LOOKBACK_QUARTERS,
  };
  if (!indicator) return out;
  if (scope_type === 'cps') return out;  // CPS 实收不在 Kpi 表，没有可对账的"最终实际"

  const version = await currentModelVersion({ scope_type, scope_id, indicator });
  const compat = comparableVersions(version);
  out.model_version = version;
  out.comparable_versions = compat;
  if (!version) return out;              // 该 scope+指标压根没有快照 → 早退，别做十几次空查询

  const targets = recentQuarters(y).filter((q) => isQuarterCompleted(q.quarter, q.year));
  const history = await loadHistory({ scope_type, scope_id, indicator }, targets);
  const perHorizon = Object.fromEntries(HORIZONS.map((h) => [h, []]));
  const quarterRows = [];

  for (const { quarter, year: qy } of targets.slice(0, LOOKBACK_QUARTERS)) {
    const actual = history.actual(qy, quarter);
    if (!(actual > 0)) continue;
    const { end } = quarterRange(quarter, qy);
    const prevQ = prevQuarterOf(quarter, qy);

    // 本季视界：该季度内的快照；下季视界：上一季度内的快照（跨年照取）
    const windows = [
      { horizon: 'current_quarter', snaps: history.snaps(qy, quarter) },
      { horizon: 'next_quarter', snaps: history.snaps(prevQ.year, prevQ.quarter) },
    ];
    const perQuarterSamples = [];
    for (const { horizon, snaps } of windows) {
      const usable = compat.length ? snaps.filter((s) => compat.includes(s.model_version)) : snaps;
      if (horizon === 'current_quarter') out.excluded_samples += snaps.length - usable.length;
      for (const s of usable) {
        const p50 = forecastValueOf(s, horizon);
        if (p50 == null) continue;
        const daysToEnd = Math.max(0, daysBetween(s.snapshot_date, end));
        const sample = { ape: Math.abs(p50 - actual) / actual, bucket: bucketOf(daysToEnd).key, days: daysToEnd };
        perHorizon[horizon].push(sample);
        if (horizon === 'current_quarter') perQuarterSamples.push(sample);
      }
    }
    if (perQuarterSamples.length) {
      const s = summarize(perQuarterSamples);
      quarterRows.push({ quarter, year: qy, actual: round2(actual), mape_pct: s.mape_pct, samples: s.samples, buckets: s.buckets });
    }
  }

  // 全年视界：该年四季齐全且已完结才可对账
  const yearsToCheck = [...new Set(targets.map((q) => q.year))];
  for (const yy of yearsToCheck) {
    if (!QUARTERS.every((q) => isQuarterCompleted(q, yy))) continue;
    const actual = history.actual(yy);
    if (!(actual > 0)) continue;
    const snaps = history.snaps(yy);
    const usable = compat.length ? snaps.filter((s) => compat.includes(s.model_version)) : snaps;
    for (const s of usable) {
      if (s.p50_year == null) continue;
      const daysToEnd = Math.max(0, daysBetween(s.snapshot_date, `${yy}-12-31`));
      perHorizon.full_year.push({ ape: Math.abs(Number(s.p50_year) - actual) / actual, bucket: bucketOf(daysToEnd).key, days: daysToEnd });
    }
  }

  for (const h of HORIZONS) out.by_horizon[h] = summarize(perHorizon[h]);
  const cur = out.by_horizon.current_quarter;
  out.quarters = quarterRows;
  out.overall_mape_pct = cur.mape_pct;
  out.samples = cur.samples;
  out.buckets = cur.buckets;
  // 显式降级标记：过滤掉旧口径后样本可能不够，调用方（校准/前端）据此回退而不是照单全收
  out.insufficient_samples = out.samples < MIN_CALIB_SAMPLES;
  return out;
}

/**
 * 校准值（供预测引擎双向放缩带宽）：现行口径样本≥MIN_CALIB_SAMPLES 才生效；6h 缓存；任何失败返回 null。
 * 返回 null 即降级——预测引擎回落到基础带宽，好过用跨口径/薄样本的脏 MAPE 把区间撑开或收死。
 */
async function getCalibration({ scope_type = 'company', scope_id = 0, indicator, year }) {
  const key = `${scope_type}|${scope_id}|${indicator}|${year}`;
  const hit = calibCache.get(key);
  if (hit && Date.now() - hit.at < CALIB_TTL_MS) return hit.value;
  try {
    const acc = await getAccuracy({ scope_type, scope_id, indicator, year });
    // 这份校准喂给的是**全年**带宽（dashboardForecastService.yearUnc），所以只认全年视界的 MAPE；
    // 顶层 overall_mape_pct 是本季视界、三桶混算——正是文件头警告的「用季末的准去收窄季初的带」。
    // 没有全年视界样本就返回 null（回落基础带宽），宁可不校准也不用错的尺子。
    const fy = acc.by_horizon && acc.by_horizon.full_year;
    const value = fy && Number.isFinite(fy.mape_pct) && (fy.samples || 0) >= MIN_CALIB_SAMPLES
      ? { mape_pct: fy.mape_pct, samples: fy.samples, model_version: acc.model_version, horizon: 'full_year' }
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
  _internal: {
    actualFor, completeAnnualActual, quarterRange, isQuarterCompleted, currentModelVersion, calibCache, MIN_CALIB_SAMPLES,
    prevQuarterOf, recentQuarters, bucketOf, forecastValueOf, summarize, BUCKETS, LOOKBACK_QUARTERS,
  },
};
