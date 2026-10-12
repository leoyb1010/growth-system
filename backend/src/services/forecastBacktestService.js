/**
 * 经营预测离线回放回测（2026-10 P1-5/P1-6）
 * ------------------------------------------------------------------
 * 旧回测（forecastAccuracyService）只能拿「当天落库的快照」对账：快照 8/7 才开始留，
 * Q2 一个样本都没有；而且快照是「当时的模型」算的，换了公式就没法回答「新模型过去准不准」。
 *
 * 这里改成滚动原点回放（rolling-origin replay）：
 *   1. 用 audit_logs 把每张 KPI 行的 actual/target 时间线还原出来（含已软删的行）；
 *   2. 对过去每一天 D，按「D 当天结束时」的输入（当日的 actual / target / 观测日）
 *      直接调用线上同一个 computeForecast（公司 + 各部门），记下本季 / 下季 p50；
 *   3. 已完结且过了补录窗的季度，拿最终实际对账：MAPE、偏差、50%/80% 区间覆盖、Brier，
 *      按距季末天数分桶（>60 / 30–60 / <30）。
 * 残差 r = log(最终实际 / p50) 汇成「残差模型」，供预测引擎给区间与达成概率
 *   （按样本量向全体收缩：单条序列样本少时更像全体，样本多时更像自己）。
 * 结果落 forecast_backtest_runs（一天一行 / 每个模型版本），前端「回测」小字与悬停读它。
 *
 * 还原口径（写给以后查数的人）：
 *  - 某行在 T 时刻的值 = T 之前最后一条日志的 new_values（日志缺字段则沿用上一个值）；
 *    T 之前没有日志：首条日志是 create → 当时不存在；否则取首条日志的 old_values（行早于审计上线）。
 *  - 正向回放不怕「中间夹着没记审计的写入」：最多是那段时间取了最后一次人工录入的值。
 *  - 同一 (部门, 季度, 年, 指标) 同时存在两行（唯一索引上线前的重复录入）→ 只认后建的那行，
 *    与今天的唯一约束一致；回放评的是模型，不是当年的重复行。
 *  - 已归档指标不参与（computeForecast 内统一剔除）。
 */
const { Kpi, AuditLog, Department } = require('../models');
const { formatDateInTimeZone, todayString } = require('../utils/businessDate');

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];
// 季度结束后多少天才算「最终实际」（Q3 补录在 10/8–10/10 完成）
const FINAL_AFTER_DAYS = 10;
// 审计日志保留 365 天，回放最多往前这么多天
const MAX_REPLAY_DAYS = 360;
// 每个分桶至少这么多残差才用经验宽度，否则回落经验常数
const MIN_POOL_SAMPLES = 20;
// 逐日样本高度自相关：按「7 个日样本 ≈ 1 个独立样本」计有效样本量
const DAYS_PER_EFFECTIVE_SAMPLE = 7;
// 向全体收缩的先验强度（有效样本数）
const SHRINK_K = 3;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const BUCKETS = [
  { key: 'far', label: '>60天' },
  { key: 'mid', label: '30–60天' },
  { key: 'near', label: '<30天' },
];

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function round2(v) { return Math.round(num(v) * 100) / 100; }
function parseJson(v) {
  if (!v) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch (e) { return null; }
}
function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  let s = String(v).trim();
  s = s.replace(' +00:00', 'Z');
  if (/^\d{4}-\d{2}-\d{2} \d/.test(s)) s = s.replace(' ', 'T');
  if (/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) s += 'Z';    // 无时区 = sqlite 存的 UTC
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
function quarterOfMonth(m) { return QUARTERS[Math.floor(m / 3)]; }
function quarterEnd(q, year) { const i = QUARTERS.indexOf(q); return new Date(Date.UTC(year, i * 3 + 3, 0)).toISOString().slice(0, 10); }
function addDaysStr(day, n) { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dayDiff(a, b) { return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000); }
function bucketOf(days) { return days > 60 ? 'far' : days >= 30 ? 'mid' : 'near'; }
function quantile(sorted, p) {
  if (!sorted.length) return null;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}
const asc = (a, b) => a - b;

/* ───────────────────────── 输入还原 ───────────────────────── */

async function loadReplayInputs() {
  const kpis = await Kpi.findAll({
    paranoid: false,
    attributes: ['id', 'dept_id', 'quarter', 'year', 'indicator_name', 'unit', 'target', 'actual', 'created_at', 'deleted_at'],
    raw: true,
  });
  const logs = await AuditLog.findAll({
    where: { table_name: 'kpis' },
    attributes: ['id', 'record_id', 'action', 'old_values', 'new_values', 'created_at'],
    order: [['created_at', 'ASC'], ['id', 'ASC']],
    raw: true,
  });
  const depts = await Department.findAll({ attributes: ['id', 'name'], raw: true });
  return { kpis, logs, depts };
}

/** 每行一条时间线：[{at, day, action, actual, target}]（已按时间排好） */
function buildTimelines(kpis, logs) {
  const byId = new Map();
  for (const k of kpis) byId.set(Number(k.id), { meta: k, events: [] });
  for (const l of logs) {
    const tl = byId.get(Number(l.record_id));
    if (!tl) continue;
    const at = toDate(l.created_at);
    if (!at) continue;
    const nv = parseJson(l.new_values) || {};
    const ov = parseJson(l.old_values) || {};
    tl.events.push({
      at, day: formatDateInTimeZone(at), action: l.action,
      actual: nv.actual !== undefined && nv.actual !== null ? num(nv.actual) : undefined,
      target: nv.target !== undefined && nv.target !== null ? num(nv.target) : undefined,
      oldActual: ov.actual !== undefined && ov.actual !== null ? num(ov.actual) : undefined,
      oldTarget: ov.target !== undefined && ov.target !== null ? num(ov.target) : undefined,
    });
  }
  for (const tl of byId.values()) tl.events.sort((a, b) => a.at - b.at);
  return byId;
}

/** 时间线在 T 时刻的状态：{exists, actual, target, asOf} */
function stateAt(tl, T) {
  const { meta, events } = tl;
  const before = [];
  for (const e of events) { if (e.at <= T) before.push(e); else break; }
  if (!before.length) {
    if (events.length) {
      const first = events[0];
      if (first.action === 'create') return { exists: false };
      const created = toDate(meta.created_at);
      if (created && created > T) return { exists: false };
      return {
        exists: true,
        actual: first.oldActual !== undefined ? first.oldActual : num(meta.actual),
        target: first.oldTarget !== undefined ? first.oldTarget : num(meta.target),
        asOf: created ? formatDateInTimeZone(created) : null,
      };
    }
    const created = toDate(meta.created_at);
    const deleted = toDate(meta.deleted_at);
    if ((created && created > T) || (deleted && deleted <= T)) return { exists: false };
    return { exists: true, actual: num(meta.actual), target: num(meta.target), asOf: created ? formatDateInTimeZone(created) : null };
  }
  let actual; let target; let asOf = null; let exists = true;
  for (const e of before) {
    if (e.action === 'delete') { exists = false; continue; }
    if (e.action === 'create') {
      exists = true;
      actual = e.actual !== undefined ? e.actual : 0;
      target = e.target !== undefined ? e.target : 0;
      asOf = e.day;
      continue;
    }
    // update
    if (actual === undefined) {
      actual = e.oldActual !== undefined ? e.oldActual : num(meta.actual);
      target = e.oldTarget !== undefined ? e.oldTarget : num(meta.target);
      const created = toDate(meta.created_at);
      asOf = created ? formatDateInTimeZone(created) : null;
    }
    if (e.actual !== undefined && e.actual !== actual) { actual = e.actual; asOf = e.day; }
    if (e.target !== undefined) target = e.target;
  }
  if (!exists) return { exists: false };
  return { exists: true, actual: num(actual), target: num(target), asOf };
}

/** T 时刻的 KPI 行集 + 观测口径；同一主键重复时只认后建的那行 */
function rowsAt(timelines, T) {
  const byKey = new Map();
  for (const tl of timelines.values()) {
    const s = stateAt(tl, T);
    if (!s.exists) continue;
    const m = tl.meta;
    const key = `${m.dept_id}|${m.quarter}|${m.year}|${m.indicator_name}`;
    const prev = byKey.get(key);
    if (prev && Number(prev.row.id) > Number(m.id)) continue;
    byKey.set(key, { row: { id: m.id, dept_id: m.dept_id, quarter: m.quarter, year: m.year, indicator_name: m.indicator_name, unit: m.unit, target: s.target, actual: s.actual }, asOf: s.asOf });
  }
  const rows = []; const asOfMap = new Map();
  for (const { row, asOf } of byKey.values()) { rows.push(row); asOfMap.set(Number(row.id), asOf); }
  return { rows, asOfMap };
}

/** 现值（最终实际）：未删除、同主键只认后建 */
function currentRows(kpis) {
  const byKey = new Map();
  for (const k of kpis) {
    if (k.deleted_at) continue;
    const key = `${k.dept_id}|${k.quarter}|${k.year}|${k.indicator_name}`;
    const prev = byKey.get(key);
    if (prev && Number(prev.id) > Number(k.id)) continue;
    byKey.set(key, { ...k, target: num(k.target), actual: num(k.actual) });
  }
  return [...byKey.values()];
}

/* ───────────────────────── 回放 ───────────────────────── */

function endOfLocalDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  // 20:00 = 每日 18:30 快照之后、当日录入基本结束；用 23:59:59 会让季末最后一天被当成「季度已结束」
  return new Date(y, m - 1, d, 20, 0, 0);
}

/**
 * 逐日回放。返回每天每个 scope×指标 的预测记录。
 * engine(rows, asOfMap, prevRows, now, year, deptFilter) → computeForecast 结果；默认线上引擎。
 */
function replay({ timelines, depts, from, to, priorWeight, engine }) {
  const dfs = require('./dashboardForecastService');
  const run = engine || ((args) => dfs.computeForecast(args));
  const records = [];
  for (let day = from; day <= to; day = addDaysStr(day, 1)) {
    const T = endOfLocalDay(day);
    const year = Number(day.slice(0, 4));
    const { rows, asOfMap } = rowsAt(timelines, T);
    const yearRows = rows.filter((r) => Number(r.year) === year);
    const prevRows = rows.filter((r) => Number(r.year) === year - 1);
    const scopes = [{ key: 'company|0', deptFilter: null }, ...depts.map((d) => ({ key: `dept|${d.id}`, deptFilter: d.id }))];
    for (const sc of scopes) {
      const r = sc.deptFilter ? yearRows.filter((x) => Number(x.dept_id) === Number(sc.deptFilter)) : yearRows;
      if (!r.length) continue;
      const pr = sc.deptFilter ? prevRows.filter((x) => Number(x.dept_id) === Number(sc.deptFilter)) : prevRows;
      const fc = run({ rows: r, asOfMap, prevRows: pr, depts, now: T, year, deptFilter: sc.deptFilter, residualModel: null, priorWeight });
      // 输入签名：季度切换跳变只在「两天输入完全相同」时才算（排除补录/新录入带来的变化）
      const sig = r.map((x) => `${x.id}:${x.actual}:${x.target}`).sort().join(',');
      for (const ind of fc.indicators || []) {
        const b = ind.basis || {};
        records.push({
          key: `${sc.key}|${ind.name}`, scope: sc.key, indicator: ind.name, unit: ind.unit, day, year,
          quarter: fc.current_quarter,
          direction: b.direction || 'higher_better',
          p50: num(ind.horizons?.[0]?.p50), p50Next: num(ind.horizons?.[1]?.p50), p50Year: num(ind.horizons?.[3]?.p50),
          target: num(b.current_target), actual: num(b.current_actual),
          state: b.quarter_state || null, dataAsOf: b.data_as_of || null, sig,
          daysToEnd: b.days_to_quarter_end != null ? b.days_to_quarter_end : dayDiff(day, quarterEnd(fc.current_quarter, year)),
        });
      }
    }
  }
  return records;
}

/** 各 scope×指标×季度 的最终实际与目标（与预测同一聚合口径） */
function finalsByKey(kpis, depts) {
  const { _internal } = require('./dashboardForecastService');
  const { excludeArchived } = require('../utils/indicatorLifecycle');
  const cur = excludeArchived(currentRows(kpis));
  const out = new Map();
  const years = [...new Set(cur.map((r) => Number(r.year)))];
  const scopes = [{ key: 'company|0', filter: null }, ...depts.map((d) => ({ key: `dept|${d.id}`, filter: d.id }))];
  for (const y of years) {
    for (const sc of scopes) {
      const rows = cur.filter((r) => Number(r.year) === y && (!sc.filter || Number(r.dept_id) === Number(sc.filter)));
      if (!rows.length) continue;
      const { byIndicator } = _internal.aggregateRows(rows, !sc.filter, null);
      for (const [name, { perQ }] of byIndicator) {
        for (const q of QUARTERS) {
          if (!perQ[q]) continue;
          out.set(`${sc.key}|${name}|${y}-${q}`, { actual: num(perQ[q].actual), target: num(perQ[q].target) });
        }
      }
    }
  }
  return out;
}

/* ───────────────────────── 评估 + 残差模型 ───────────────────────── */

function nextQuarterLabel(year, q) {
  const i = QUARTERS.indexOf(q);
  return i < 3 ? `${year}-${QUARTERS[i + 1]}` : `${year + 1}-Q1`;
}

/** 把回放记录对上最终实际 → 样本 */
function buildSamples(records, finals, eligible) {
  const cq = []; const next = [];
  for (const r of records) {
    const label = `${r.year}-${r.quarter}`;
    if (eligible.has(label)) {
      const f = finals.get(`${r.key}|${label}`);
      if (f && f.actual > 0 && r.p50 > 0) {
        cq.push({ ...r, label, final: f.actual, finalTarget: f.target, res: Math.log(f.actual / r.p50), bucket: bucketOf(r.daysToEnd) });
      }
    }
    const nl = nextQuarterLabel(r.year, r.quarter);
    if (eligible.has(nl)) {
      const f = finals.get(`${r.key}|${nl}`);
      if (f && f.actual > 0 && r.p50Next > 0) next.push({ ...r, label: nl, final: f.actual, res: Math.log(f.actual / r.p50Next) });
    }
  }
  return { cq, next };
}

/** 由样本建残差模型；exclude 给 LOQO（留一季度）用 */
function buildResidualModel(samples, { excludeLabel = null } = {}) {
  const use = samples.cq.filter((s) => s.label !== excludeLabel);
  const useNext = samples.next.filter((s) => s.label !== excludeLabel);
  const pool = {};
  for (const b of BUCKETS) {
    const abs = use.filter((s) => s.bucket === b.key).map((s) => Math.abs(s.res)).sort(asc);
    pool[b.key] = abs.length >= MIN_POOL_SAMPLES ? { h50: quantile(abs, 0.5), h80: quantile(abs, 0.8), n: abs.length } : null;
  }
  const nextAbs = useNext.map((s) => Math.abs(s.res)).sort(asc);
  const poolNext = nextAbs.length >= MIN_POOL_SAMPLES ? { h50: quantile(nextAbs, 0.5), h80: quantile(nextAbs, 0.8), n: nextAbs.length } : null;
  // 标准化残差（|r| / 该桶全体 h50）的经验分布，抽 201 个分位点存
  const z = use.filter((s) => pool[s.bucket] && pool[s.bucket].h50 > 0).map((s) => Math.abs(s.res) / pool[s.bucket].h50).sort(asc);
  const zs = z.length >= MIN_POOL_SAMPLES ? Array.from({ length: 201 }, (_, i) => Number(quantile(z, i / 200).toFixed(4))) : null;
  const shrink = (own, p) => {
    if (!p) return null;
    if (!own.length) return { ...p, n: 0, shrunk: true };
    const neff = own.length / DAYS_PER_EFFECTIVE_SAMPLE;
    const s = own.slice().sort(asc);
    const mix = (mine, all) => (neff * mine + SHRINK_K * all) / (neff + SHRINK_K);
    return { h50: mix(quantile(s, 0.5), p.h50), h80: mix(quantile(s, 0.8), p.h80), n: own.length };
  };
  const pooledResid = { cq: pool, next: poolNext, zs };
  const series = {};
  const keys = [...new Set([...use.map((s) => s.key), ...useNext.map((s) => s.key)])];
  for (const key of keys) {
    const mine = use.filter((s) => s.key === key);
    const cqB = {};
    for (const b of BUCKETS) cqB[b.key] = shrink(mine.filter((s) => s.bucket === b.key).map((s) => Math.abs(s.res)), pool[b.key]);
    series[key] = { cq: cqB, next: shrink(useNext.filter((s) => s.key === key).map((s) => Math.abs(s.res)), poolNext), zs };
  }
  const round4 = (o) => (o ? { h50: Number(o.h50.toFixed(4)), h80: Number(o.h80.toFixed(4)), n: o.n } : null);
  const fmt = (r) => ({ cq: Object.fromEntries(BUCKETS.map((b) => [b.key, round4(r.cq[b.key])])), next: round4(r.next), zs: r.zs });
  return { pooled: fmt(pooledResid), series: Object.fromEntries(Object.entries(series).map(([k, v]) => [k, fmt(v)])) };
}

function residFor(model, key) { return (model.series[key]) || model.pooled; }

/** 指标汇总：MAPE / 偏差 / 覆盖 / Brier（区间与概率用留一季度的残差模型，避免样本内自证） */
function evaluateSamples(samples) {
  const { _internal } = require('./dashboardForecastService');
  const labels = [...new Set(samples.cq.map((s) => s.label))].sort();
  const loqo = new Map(labels.map((l) => [l, labels.length > 1 ? buildResidualModel(samples, { excludeLabel: l }) : buildResidualModel(samples)]));
  const scored = samples.cq.map((s) => {
    const model = loqo.get(s.label);
    const resid = residFor(model, s.key);
    const w = _internal.currentQuarterWidth(resid, s.state === 'pending_entry' ? 'far' : s.bucket, 0.18, 0);
    const lo50 = s.p50 * Math.exp(-w.h50), hi50 = s.p50 * Math.exp(w.h50);
    const lo80 = s.p50 * Math.exp(-w.h80), hi80 = s.p50 * Math.exp(w.h80);
    let brier = null;
    if (s.target > 0 && s.state === 'normal') {
      const pr = _internal.quarterProbability(s.p50, s.target, w, s.direction);
      const hit = s.direction === 'lower_better' ? s.final <= s.target : s.final >= s.target;
      if (pr) brier = ((pr.prob_pct / 100) - (hit ? 1 : 0)) ** 2;
    }
    return {
      ...s, ape: Math.abs(s.p50 - s.final) / s.final, err: (s.p50 - s.final) / s.final,
      in50: s.final >= lo50 && s.final <= hi50, in80: s.final >= lo80 && s.final <= hi80, brier, widthSource: w.source,
    };
  });
  const agg = (list) => {
    if (!list.length) return { samples: 0, mape_pct: null, bias_pct: null, cover50_pct: null, cover80_pct: null, brier: null, brier_samples: 0 };
    const br = list.filter((x) => x.brier != null);
    const mean = (f) => list.reduce((s, x) => s + f(x), 0) / list.length;
    return {
      samples: list.length,
      mape_pct: round2(mean((x) => x.ape) * 100),
      bias_pct: round2(mean((x) => x.err) * 100),
      cover50_pct: round2(mean((x) => (x.in50 ? 1 : 0)) * 100),
      cover80_pct: round2(mean((x) => (x.in80 ? 1 : 0)) * 100),
      brier: br.length ? Number((br.reduce((s, x) => s + x.brier, 0) / br.length).toFixed(4)) : null,
      brier_samples: br.length,
    };
  };
  const series = {};
  for (const key of [...new Set(scored.map((s) => s.key))]) {
    const mine = scored.filter((s) => s.key === key);
    const quarters = [...new Set(mine.map((s) => s.label))].sort().map((label) => {
      const inQ = mine.filter((s) => s.label === label);
      return {
        label, quarter: label.slice(5), year: Number(label.slice(0, 4)),
        final: round2(inQ[0].final),
        ...agg(inQ),
        buckets: BUCKETS.map((b) => ({ key: b.key, label: b.label, ...agg(inQ.filter((s) => s.bucket === b.key)) })),
      };
    });
    const latest = quarters[quarters.length - 1];
    const nextS = samples.next.filter((s) => s.key === key);
    series[key] = {
      quarter: latest.quarter, year: latest.year, label: latest.label,
      mape_pct: latest.mape_pct, bias_pct: latest.bias_pct, cover50_pct: latest.cover50_pct, cover80_pct: latest.cover80_pct,
      brier: latest.brier, samples: latest.samples,
      overall: agg(mine),
      quarters,
      next_quarter: nextS.length ? {
        samples: nextS.length,
        mape_pct: round2(nextS.reduce((s, x) => s + Math.abs(Math.exp(-x.res) - 1), 0) / nextS.length * 100),
      } : null,
    };
  }
  const result = { series, pooled: agg(scored), by_bucket: BUCKETS.map((b) => ({ key: b.key, label: b.label, ...agg(scored.filter((s) => s.bucket === b.key)) })) };
  Object.defineProperty(result, '_scored', { value: scored, enumerable: false });   // 逐样本明细：只给脚本核对，不落库
  return result;
}

/** 季度切换跳变：上季最后一天的「下季度」p50 vs 新季第一天的「本季度」p50（新季当天无录入时才算） */
function switchJumps(records) {
  const byKeyDay = new Map(records.map((r) => [`${r.key}|${r.day}`, r]));
  const out = [];
  for (const r of records) {
    const md = r.day.slice(5);
    if (!['03-31', '06-30', '09-30', '12-31'].includes(md)) continue;
    const nextDay = addDaysStr(r.day, 1);
    const n = byKeyDay.get(`${r.key}|${nextDay}`);
    if (!n || !(r.p50Next > 0)) continue;
    if (n.actual > 0 || n.sig !== r.sig) continue;   // 两天之间有录入/补录：不是「同一份输入」
    out.push({ key: r.key, from: r.day, to: nextDay, next_p50: round2(r.p50Next), current_p50: round2(n.p50), jump_pct: round2(Math.abs(n.p50 - r.p50Next) / r.p50Next * 100) });
  }
  return out;
}

/**
 * 跑一次完整回测（不落库）。
 * @returns {{computed_at, window, eligible_quarters, prior_target_weight, summary, residual_model, switch_jumps}}
 */
// 主力序列（选 w 时看这几条：金额类、业务方日常盯的）
const MAIN_INDICATORS = ['GMV', '净利润', 'CPS GMV', '学习会员GMV', 'B端兜底价GMV'];
const PRIOR_WEIGHT_SWEEP = [0, 0.25, 0.5, 0.75, 1];

function mapeOf(list) {
  return list.length ? round2(list.reduce((s, x) => s + Math.abs(x.p50 - x.final) / x.final, 0) / list.length * 100) : null;
}

async function computeBacktest({ inputs, today = todayString(), priorWeight, engine, sweep = false } = {}) {
  const data = inputs || await loadReplayInputs();
  const timelines = buildTimelines(data.kpis, data.logs);
  const firstLog = data.logs.length ? formatDateInTimeZone(toDate(data.logs[0].created_at)) : null;
  const empty = { computed_at: new Date().toISOString(), window: null, eligible_quarters: [], summary: { series: {}, pooled: null, by_bucket: [] }, residual_model: null, switch_jumps: [] };
  if (!firstLog) return empty;
  // 可对账的季度：季末 + 补录窗 < 今天，且回放窗口覆盖该季度
  const from = firstLog > addDaysStr(today, -MAX_REPLAY_DAYS) ? firstLog : addDaysStr(today, -MAX_REPLAY_DAYS);
  const eligible = new Set();
  let to = null;
  const y0 = Number(from.slice(0, 4)); const y1 = Number(today.slice(0, 4));
  for (let y = y0; y <= y1; y++) {
    for (const q of QUARTERS) {
      const end = quarterEnd(q, y);
      if (dayDiff(end, today) <= FINAL_AFTER_DAYS) continue;
      if (end < from) continue;
      eligible.add(`${y}-${q}`);
      if (!to || end > to) to = end;
    }
  }
  if (!to) return { ...empty, window: { from, to: null } };
  // 回放到「最后一个可对账季度的季末后一天」：季度切换跳变要看到新季首日
  const replayTo = addDaysStr(to, 1) < today ? addDaysStr(to, 1) : to;
  const records = replay({ timelines, depts: data.depts, from, to: replayTo, priorWeight, engine });
  const finals = finalsByKey(data.kpis, data.depts);
  const samples = buildSamples(records, finals, eligible);
  const residualModel = samples.cq.length ? buildResidualModel(samples) : null;
  const summary = samples.cq.length ? evaluateSamples(samples) : empty.summary;
  // 先验目标权重 w 的灵敏度：每次回测都把各 w 的本季 MAPE 一并留下，数据变了据此重选
  let sweepOut = null;
  if (sweep && !engine) {
    sweepOut = PRIOR_WEIGHT_SWEEP.map((w) => {
      const recs = replay({ timelines, depts: data.depts, from, to: replayTo, priorWeight: w });
      const sm = buildSamples(recs, finals, eligible).cq;
      const main = sm.filter((x) => MAIN_INDICATORS.includes(x.indicator));
      return {
        w,
        mape_all_pct: mapeOf(sm),
        mape_entered_pct: mapeOf(sm.filter((x) => x.actual > 0)),
        mape_main_pct: mapeOf(main),
        mape_main_entered_pct: mapeOf(main.filter((x) => x.actual > 0)),
        samples: sm.length,
      };
    });
  }
  return {
    computed_at: new Date().toISOString(),
    window: { from, to: replayTo },
    prior_weight_sweep: sweepOut,
    eligible_quarters: [...eligible].sort(),
    prior_target_weight: priorWeight != null ? priorWeight : require('./dashboardForecastService')._internal.PRIOR_TARGET_WEIGHT,
    summary,
    residual_model: residualModel,
    switch_jumps: switchJumps(records),
    _records: records,
    _samples: samples,
  };
}

/* ───────────────────────── 落库 + 缓存 ───────────────────────── */

let cache = null;     // { at, value }
let inflight = null;

function toPersisted(result) {
  const { _records, _samples, ...rest } = result;
  void _records; void _samples;
  return rest;
}

/** 回测并落库（同日同版本原地更新）；返回落库内容 */
// 一行 ~60KB：只留最近这么多天，够看趋势、不让表随年份线性膨胀
const KEEP_DAYS = 60;

async function runAndPersist({ today = todayString(), sweep = true } = {}) {
  const { Op } = require('sequelize');
  const { ForecastBacktestRun } = require('../models');
  const { MODEL_VERSION } = require('./forecastSnapshotService');
  const result = toPersisted(await computeBacktest({ today, sweep }));
  const row = { run_date: today, model_version: MODEL_VERSION, prior_weight: result.prior_target_weight ?? null, summary_json: JSON.stringify(result) };
  const existing = await ForecastBacktestRun.findOne({ where: { run_date: today, model_version: MODEL_VERSION } });
  if (existing) await existing.update(row); else await ForecastBacktestRun.create(row);
  await ForecastBacktestRun.destroy({ where: { run_date: { [Op.lt]: addDaysStr(today, -KEEP_DAYS) } } })
    .catch((e) => console.error('[预测回测] 旧记录清理失败（不影响本次）:', e.message));
  cache = { at: Date.now(), value: shapeModel(result) };
  return result;
}

function shapeModel(result) {
  if (!result || !result.residual_model) return null;
  const series = {};
  const rm = result.residual_model;
  for (const [key, resid] of Object.entries(rm.series || {})) {
    const s = result.summary?.series?.[key];
    series[key] = {
      resid,
      summary: s ? {
        quarter: s.quarter, year: s.year, label: s.label, mape_pct: s.mape_pct, bias_pct: s.bias_pct,
        cover50_pct: s.cover50_pct, cover80_pct: s.cover80_pct, brier: s.brier, samples: s.samples,
        quarters: (s.quarters || []).map((q) => ({ label: q.label, mape_pct: q.mape_pct, bias_pct: q.bias_pct, cover50_pct: q.cover50_pct, cover80_pct: q.cover80_pct, samples: q.samples, buckets: q.buckets })),
      } : null,
    };
  }
  return { computed_at: result.computed_at, pooled: { resid: rm.pooled }, series };
}

/**
 * 预测引擎读的残差模型：进程内 6h 缓存 → 当前模型版本最近一次落库 → 都没有就现算一次并落库。
 * 任何失败返回 null（引擎回落经验常数），绝不拖垮预测。
 */
async function getResidualModel() {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const { ForecastBacktestRun } = require('../models');
      const { MODEL_VERSION } = require('./forecastSnapshotService');
      const row = await ForecastBacktestRun.findOne({
        where: { model_version: MODEL_VERSION },
        order: [['run_date', 'DESC'], ['id', 'DESC']],
        raw: true,
      });
      if (row && row.run_date >= addDaysStr(todayString(), -7)) {
        const value = shapeModel(parseJson(row.summary_json));
        cache = { at: Date.now(), value };
        return value;
      }
      // 懒加载路径不跑先验权重灵敏度（省 5 次回放，首个请求不多等）；每日 cron 与管理员重跑会带上
      const result = await runAndPersist({ sweep: false });
      return cache ? cache.value : shapeModel(result);
    } catch (e) {
      console.error('[预测回测] 残差模型不可用，回落经验常数:', e.message);
      cache = { at: Date.now(), value: null };
      return null;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** 最近一次落库结果（给 /forecast/backtest）；没有就现算 */
async function getLatestRun() {
  const { ForecastBacktestRun } = require('../models');
  const { MODEL_VERSION } = require('./forecastSnapshotService');
  const row = await ForecastBacktestRun.findOne({ where: { model_version: MODEL_VERSION }, order: [['run_date', 'DESC'], ['id', 'DESC']], raw: true });
  if (row) return { run_date: row.run_date, model_version: row.model_version, ...parseJson(row.summary_json) };
  const r = await runAndPersist();
  return { run_date: todayString(), model_version: MODEL_VERSION, ...r };
}

function resetCache() { cache = null; inflight = null; }

module.exports = {
  computeBacktest, runAndPersist, getResidualModel, getLatestRun, resetCache,
  _internal: {
    loadReplayInputs, buildTimelines, stateAt, rowsAt, currentRows, replay, finalsByKey, buildSamples, buildResidualModel,
    evaluateSamples, switchJumps, toDate, quantile, bucketOf, FINAL_AFTER_DAYS, MIN_POOL_SAMPLES, shapeModel,
  },
};
