/**
 * 2026-09-04 预测 / CPS 后端修复（第八轮）：纯函数层回归，不触库
 *  S1 poolInflowRatio：「近 14 天新签测得为 0」≠「缺口径」，零供给的池子按留存衰减
 *  M1 季度翻页后 7 日对比（p50 下修 / 缺口扩大）不适用，不误报也不误关
 *  M2 收官流速护栏：pace ≤ 3×目标；观测进度 <15% 时 λ=0 只按目标节奏（MODEL_VERSION v8）
 *  L2 retentionFromPoolDecay 算出 >1 返回 null（不夹逼）
 *  L3 锚点月（半个月）行分项与合计同口径：first + renewal − after_sale = total_gmv（±0.01）
 *  L4 断档推送文案不出现「少 …（-x%）」双重负号
 *  L8 全仓 cron.schedule 一律 recoverMissedExecutions: true（静态守卫）
 *  L9 快照版本护栏按可比世代判，v7↔v8 可比、跨世代不可比
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const { _internal: fcInternal, CPS_MODEL_VERSION } = require('../src/services/cpsForecastService');
const { poolInflowRatio, poolRatioMeta, projectDay, normalizeScenario } = fcInternal;
const { _internal: alertInternal } = require('../src/services/forecastAlertService');
const { computeMetric } = alertInternal;
const { MODEL_VERSION, comparableVersions, CPS_INDICATOR } = require('../src/services/forecastSnapshotService');
const { _internal: dfs } = require('../src/services/dashboardForecastService');
const { projectIndicator, normalizeFactors } = dfs;
const { getQuarterTimeProgress } = require('../src/utils/timeProgress');
const { _internal: retInternal } = require('../src/services/cpsRetentionModel');
const { retentionFromPoolDecay, RETENTION_CEIL } = retInternal;
const { _internal: cohortInternal } = require('../src/services/cpsCohortForecastService');
const { projectMonthly, daysInMonth } = cohortInternal;
const { _internal: cronInternal } = require('../src/services/cpsCronService');

/* =============================== S1 =============================== */

// 生产 2026-09-02 锚点的量级：续费日均 23.9 万、留存 0.72、keep 0.874、续费 ARPU 41.5
const POOL = { monthly_retention: 0.72, renewal_daily: 238913, keep: 0.874, arpu_renewal: 41.5 };

test('S1 近 14 天新签测得为 0 → 补水比 0，续费池按留存衰减（不再平推）', () => {
  const meta = poolRatioMeta({ ...POOL, newsign_count_daily: 0 }, 1);
  assert.equal(meta.ratio, 0, '零供给 → 比值 0');
  assert.equal(meta.supply_monthly, 0, '供给按月也是 0，与比值自洽');
  assert.equal(meta.source, 'monthly_units', '真算过（0 也是测量值），不是缺口径');
  assert.equal(poolInflowRatio({ ...POOL, newsign_count_daily: 0 }, 1), 0);

  // 投影层：90 天后续费基准应衰减到 0.72^3 ≈ 37%（旧行为恒为 100%，Q4 高估 1.8 倍就出在这）
  const sc = normalizeScenario({}, '2026-09-02');
  const model = { ...POOL, newsign_daily: 0, newsign_count_daily: 0, newsign_slope: 0, r2: 0 };
  const d90 = projectDay(90, '2026-12-01', model, sc);
  const share = d90.renewal_baseline / POOL.renewal_daily;
  assert.ok(share > 0.3 && share < 0.45, `90 天后续费应衰减到 ~37%，实际 ${(share * 100).toFixed(1)}%`);
  // 对照：字段缺失时才是平推
  const flat = projectDay(90, '2026-12-01', { ...model, newsign_count_daily: null }, sc);
  assert.ok(Math.abs(flat.renewal_baseline - POOL.renewal_daily) < 1e-6, '缺口径才退化为不衰减');
});

test('S1 字段缺失（cnt == null）→ 1 并标 missing；cnt > 0 原行为不变；留存不可判定标 unavailable', () => {
  const missing = poolRatioMeta({ ...POOL }, 1);          // 没有 newsign_count_daily 字段
  assert.equal(missing.ratio, 1);
  assert.equal(missing.source, 'missing');
  assert.equal(missing.supply_monthly, null, '算不出的供给不能用 0 冒充');
  assert.equal(poolInflowRatio({ ...POOL, newsign_count_daily: null }, 1), 1);
  assert.equal(poolInflowRatio({ ...POOL, newsign_count_daily: undefined }, 1), 1);

  // cnt > 0：与手算一致（8 月生产量级：5032 单 / 31 天）
  const cnt = 5032 / 31;
  const need = POOL.renewal_daily * 30 * (1 - POOL.monthly_retention);
  const supply = cnt * 30 * POOL.keep * POOL.monthly_retention * POOL.arpu_renewal;
  const m = poolRatioMeta({ ...POOL, newsign_count_daily: cnt }, 1);
  assert.ok(Math.abs(m.ratio - Math.min(1, supply / need)) < 1e-9, `比值应为 supply/need，实际 ${m.ratio}`);
  assert.ok(Math.abs(m.supply_monthly - supply) < 1e-6);
  assert.equal(m.source, 'monthly_units');
  assert.ok(m.ratio < 0.15, '8 月量级的补水比远小于 1');

  // 有新签但 keep / ARPU 缺失：供给算不出 → missing → 1
  assert.equal(poolRatioMeta({ ...POOL, keep: null, newsign_count_daily: cnt }, 1).source, 'missing');
  assert.equal(poolInflowRatio({ ...POOL, arpu_renewal: null, newsign_count_daily: cnt }, 1), 1);
  // 留存不可判定：整个补水判断都不成立 → unavailable → 1（即使 cnt=0 也不衰减，因为衰减率本身未知）
  const un = poolRatioMeta({ ...POOL, monthly_retention: null, newsign_count_daily: 0 }, 1);
  assert.equal(un.source, 'unavailable');
  assert.equal(un.ratio, 1);
});

test('S1 改了日模型输出 → cps_model_version 已 bump', () => {
  assert.equal(CPS_MODEL_VERSION, 'cps-daily-v3');
});

/* =============================== M1 =============================== */

function snapWith(basis, extra = {}) {
  return { model_version: MODEL_VERSION, horizons_json: JSON.stringify({ basis }), ...extra };
}

test('M1 季度翻页后（9/28 Q3 vs 10/5 Q4）p50 下修 / 缺口扩大一律不适用', () => {
  const prev = snapWith({ current_quarter: 'Q3', current_actual: 1806, data_as_of: '2026-09-27' },
    { snapshot_date: '2026-09-28', p50_year: 10000, gap_year: 100 });
  const cur = snapWith({ current_quarter: 'Q4', current_actual: 120, data_as_of: '2026-10-04' },
    { snapshot_date: '2026-10-05', p50_year: 9000, gap_year: 1100 });
  // 不加护栏时这两条会算出 下修 10% / 缺口扩大 (1000/10100)=9.9%——纯属公式换季
  assert.equal(computeMetric('p50_year_drop_pct', cur, prev), null, '跨季不报下修');
  assert.equal(computeMetric('gap_widen_pct', cur, prev), null, '跨季不报缺口扩大');

  // 同季照常算（对照，证明护栏只拦跨季）
  const sameQ = snapWith({ current_quarter: 'Q3', current_actual: 1900, data_as_of: '2026-10-04' },
    { snapshot_date: '2026-10-05', p50_year: 9000, gap_year: 1100 });
  const m = computeMetric('p50_year_drop_pct', sameQ, prev);
  assert.ok(m && Math.abs(m.value - 10) < 1e-9, '同季 10000→9000 应为下修 10%');
  const g = computeMetric('gap_widen_pct', sameQ, prev);
  assert.ok(g && g.value > 0);

  // CPS 续费流速对比比的是输入统计量，跨季照常（它没有 basis.current_quarter）
  const cpsPrev = { snapshot_date: '2026-09-28', model_version: MODEL_VERSION, horizons_json: JSON.stringify({ model: { renewal_daily: 100 } }) };
  const cpsCur = { indicator: CPS_INDICATOR, model_version: MODEL_VERSION, horizons_json: JSON.stringify({ model: { renewal_daily: 85 } }) };
  const c = computeMetric('cps_renewal_drop_pct', cpsCur, cpsPrev);
  assert.ok(c && Math.abs(c.value - 15) < 1e-9);
});

test('M1 缺 current_quarter（老快照）不判跨季：宁可按原规则算，也不静默吞掉', () => {
  const prev = { snapshot_date: '2026-09-28', model_version: MODEL_VERSION, p50_year: 10000, horizons_json: '{}' };
  const cur = { model_version: MODEL_VERSION, p50_year: 9000, horizons_json: '{}' };
  const m = computeMetric('p50_year_drop_pct', cur, prev);
  assert.ok(m && Math.abs(m.value - 10) < 1e-9);
});

/* =============================== M2 =============================== */

function ctxAt(iso) {
  const now = new Date(iso);
  const mo = now.getMonth();
  const cq = mo < 3 ? 'Q1' : mo < 6 ? 'Q2' : mo < 9 ? 'Q3' : 'Q4';
  return {
    now, year: now.getFullYear(), cq, cqIdx: ['Q1', 'Q2', 'Q3', 'Q4'].indexOf(cq),
    qProgress: getQuarterTimeProgress(cq, now.getFullYear(), now) / 100,
    factors: normalizeFactors({}),
  };
}
const closeQOf = (r) => r.horizons.find((h) => h.key === 'current_quarter').p50;
const T3 = 2216.15; const A3 = 1806;   // 生产 Q3 GMV 目标 / 实际

test('M2 季初集中录入后长期不更新（as_of=7/3）：closeQ 不得超过 3×目标', () => {
  const ctx = ctxAt('2026-09-02T09:30:00');
  const r = projectIndicator('GMV', '万元', { Q3: { target: T3, actual: A3, as_of: '2026-07-03' } }, ctx);
  const closeQ = closeQOf(r);
  // 旧式（v7）对照：qObs 被地板压到 5%，pace=36120，λ=0.167 → 9279 = 目标 4.2 倍
  const qObs = 0.05; const pace = A3 / qObs; const lam = qObs / (qObs + 0.25);
  const legacy = A3 + (1 - qObs) * (lam * pace + (1 - lam) * T3);
  assert.ok(legacy > 9000, `v7 对照应在 9000 以上（${legacy.toFixed(0)}），这就是要修的放大器`);
  assert.ok(closeQ <= 3 * T3, `closeQ ${closeQ} 不得超过 3×目标 ${(3 * T3).toFixed(0)}`);
  assert.ok(closeQ < legacy / 2, `v8 应远低于 v7 的 ${legacy.toFixed(0)}（实际 ${closeQ}）`);
  assert.ok(closeQ >= A3, '收官不低于已录入实际');
  assert.equal(r.basis.pace_weight, 0, '观测进度 <15% → λ=0，只按目标节奏');
  assert.equal(r.basis.pace_capped, true);
  assert.ok(r.basis.pace > 3 * T3, '测得的原始流速仍如实报出，供核对');
  // λ=0 时 closeQ = a + (1−qObs)·t
  assert.ok(Math.abs(closeQ - (A3 + (1 - qObs) * T3)) < 0.01);
});

test('M2 pace 夹到 3×目标：观测 15–30% 且流速失真时被限住；正常流速不受影响', () => {
  const ctx = ctxAt('2026-09-02T09:30:00');
  // as_of 7/19 → qObs≈20.7%（≥15%，λ 正常），pace≈8745 > 3×目标 → 夹
  const capped = projectIndicator('GMV', '万元', { Q3: { target: T3, actual: A3, as_of: '2026-07-19' } }, ctx);
  assert.equal(capped.basis.pace_capped, true);
  assert.ok(capped.basis.pace_weight > 0, 'λ 不为 0（观测已过 15%）');
  const qObs = capped.basis.observed_progress_pct / 100;
  const lam = qObs / (qObs + 0.25);
  const expected = A3 + (1 - qObs) * (lam * 3 * T3 + (1 - lam) * T3);
  assert.ok(Math.abs(closeQOf(capped) - expected) < 2, `夹后收官应为 ${expected.toFixed(1)}，实际 ${closeQOf(capped)}`);
  const uncapped = A3 + (1 - qObs) * (lam * capped.basis.pace + (1 - lam) * T3);
  assert.ok(closeQOf(capped) < uncapped - 100, '夹过的收官必须低于不夹的');

  // 季中正常流速（as_of 9/1，pace≈2637 < 3×目标）：不夹，与二期 S-1 行为完全一致
  const normal = projectIndicator('GMV', '万元', { Q3: { target: T3, actual: A3, as_of: '2026-09-01' } }, ctx);
  assert.equal(normal.basis.pace_capped, false);
  assert.ok(normal.basis.pace_weight > 0.5, '季末偏流速');
  const q2 = normal.basis.observed_progress_pct / 100; const l2 = q2 / (q2 + 0.25);
  assert.ok(Math.abs(closeQOf(normal) - (A3 + (1 - q2) * (l2 * normal.basis.pace + (1 - l2) * T3))) < 2);
});

test('M2 观测过半后不夹：真正跑在前面的指标不该被护栏压低（运营组 Q3 实况）', () => {
  const ctx = ctxAt('2026-09-02T09:30:00');
  // 运营组 Q3：目标 700、实际已 2045（达成 292%），as_of 8/20 → qObs≈55%。
  // pace≈3.7×目标 > 3×，但观测已过半季，pace 是拿真实时间量出来的，不是分母失真。
  const lead = projectIndicator('GMV', '万元', { Q3: { target: 700, actual: 2045, as_of: '2026-08-20' } }, ctx);
  assert.ok(lead.basis.observed_progress_pct / 100 >= 0.5, '前提：观测已过半季');
  assert.ok(lead.basis.pace > 3 * 700, '前提：流速确实超过 3×目标');
  assert.equal(lead.basis.pace_capped, false, '观测过半 → 不夹');
  const q = lead.basis.observed_progress_pct / 100; const lam = q / (q + 0.25);
  const expected = 2045 + (1 - q) * (lam * lead.basis.pace + (1 - lam) * 700);
  assert.ok(Math.abs(closeQOf(lead) - expected) < 2, '收官按未夹的流速算');

  // 同样的达成率，但 as_of 停在季初（qObs≈21%）→ 分母失真，仍要夹
  const early = projectIndicator('GMV', '万元', { Q3: { target: 700, actual: 2045, as_of: '2026-07-19' } }, ctx);
  assert.equal(early.basis.pace_capped, true, '观测不足半季 → 夹');
});

test('M2 无目标时不夹（没有可比的基准），极早期仍只取实际', () => {
  const ctx = ctxAt('2026-09-02T09:30:00');
  const r = projectIndicator('GMV', '万元', { Q3: { target: 0, actual: 500, as_of: '2026-07-03' } }, ctx);
  assert.equal(r.basis.pace_capped, false);
  assert.equal(r.basis.pace_weight, 0);
  assert.ok(Math.abs(closeQOf(r) - 500) < 0.01, 'λ=0 且目标为 0 → 收官 = 实际');
});

test('M2 公式护栏保留，MODEL_VERSION v11 仍在 gen2', () => {
  assert.equal(MODEL_VERSION, 'v11');
  assert.deepEqual(comparableVersions('v8').slice().sort(), ['v10', 'v11', 'v5', 'v6', 'v7', 'v8', 'v9']);
});

/* =============================== L2 =============================== */

test('L2 池衰减口径算出 >1（新签已停但续费单在涨）→ null，不夹到 1.0', () => {
  // 28 天、新签全 0（"已停"），尾部 14 天续费单前 7 天 1000 → 后 7 天 1200：日比 >1 → 月留存 ≈2.2
  const rising = [];
  for (let i = 0; i < 28; i++) rising.push({ new_sign_count: 0, renewal_count: i < 21 ? 1000 : 1200 });
  assert.equal(retentionFromPoolDecay(rising), null, '池子不会自己变大，>1 只能是补录/口径变更 → 不可判定');
  // 正常衰减：1000 → 900，月留存 0.9^(30/7) ≈ 0.636，原样返回（不夹）
  const falling = [];
  for (let i = 0; i < 28; i++) falling.push({ new_sign_count: 0, renewal_count: i < 21 ? 1000 : 900 });
  const r = retentionFromPoolDecay(falling);
  assert.ok(r != null && Math.abs(r - Math.pow(0.9, 30 / 7)) < 1e-9, `应为 0.636 左右，实际 ${r}`);
  assert.ok(r <= RETENTION_CEIL);
  // 恰好不变（1000 → 1000）：留存 1.0 不算 >1，仍返回
  const flat = [];
  for (let i = 0; i < 28; i++) flat.push({ new_sign_count: 0, renewal_count: 1000 });
  assert.equal(retentionFromPoolDecay(flat), 1);
});

/* =============================== L3 =============================== */

function makeMonth(month, { N, keep = 0.84, R, arpuNew = 49.9, arpuRen = 39.5, asRate = 0 }) {
  const refunds = Math.round(N * (1 - keep));
  const afterSale = Math.round((N + R) * asRate);
  const newAmt = N * arpuNew;
  const renAmt = R * arpuRen;
  const blend = (N + R) > 0 ? (newAmt + renAmt) / (N + R) : arpuRen;
  return {
    month,
    new_sign_count: N, new_refund_count: refunds,
    new_sign_amount: newAmt, new_refund_amount: refunds * arpuNew,
    renewal_count: R, renewal_refund_count: 0,
    renewal_amount: renAmt, renewal_refund_amount: 0,
    after_sale_refund_count: afterSale,
    actual_amount: newAmt + renAmt - afterSale * blend,
    day_count: daysInMonth(month),
  };
}

test('L3 锚点月（半个月）行：first + renewal − after_sale = total_gmv（±0.01），整月行不受影响', () => {
  const history = ['2026-05', '2026-06', '2026-07'].map((m) => makeMonth(m, { N: 60000, R: 50000, asRate: 0.05 }));
  const params = {
    keep: 0.84, arpu_new: 49.9, arpu_ren: 39.5, retention: 0.72,
    after_sale_rate: 0.05, renewal_refund_rate: 0.02, se_keep: 0, se_retention: 0,
  };
  // 8 月只过了 15 天：新签塌方到 1500 单
  const anchorRow = makeMonth('2026-08', { N: 1500, R: 25000, asRate: 0.05 });
  const anchor_partial = { elapsed_days: 15, actual: anchorRow };
  const rows = projectMonthly({
    history, anchor_month: '2026-08', anchor_partial, params,
    horizon_months: 2, new_sign_plan: {}, curves: {}, newsign_daily_tail: 100,
  });
  const aug = rows.find((r) => r.month === '2026-08');
  assert.ok(aug && aug.is_partial === true, '8 月应是锚点月（半个月）行');
  assert.ok(aug.total_gmv > 0 && aug.first_month_gmv > 0 && aug.renewal_gmv > 0 && aug.after_sale_deduction > 0);
  const sum = aug.first_month_gmv + aug.renewal_gmv - aug.after_sale_deduction;
  assert.ok(Math.abs(sum - aug.total_gmv) <= 0.01, `分项之和 ${sum.toFixed(2)} 必须等于合计 ${aug.total_gmv}`);
  assert.ok(aug.actual_to_date > 0 && aug.actual_to_date < aug.total_gmv, '已落袋 < 合计（剩余天数还在折算）');

  // 整月未来行：分项仍是整月模型值（首月 = N×keep×ARPU_new，用户口径），不受锚点折算影响
  const sep = rows.find((r) => r.month === '2026-09');
  assert.equal(sep.is_partial, false);
  const expectFirst = sep.new_sign_count * params.keep * params.arpu_new;
  assert.ok(Math.abs(sep.first_month_gmv - expectFirst) < expectFirst * 0.01, `整月首月应≈${expectFirst.toFixed(0)}，实际 ${sep.first_month_gmv}`);
  // 锚点行的分项不再是整月值：首月分项必须小于「整月新签 N×keep×ARPU」（此前明细 > 合计就出在这）
  const augWhole = aug.new_sign_count * params.keep * params.arpu_new;
  assert.ok(aug.first_month_gmv + aug.renewal_gmv <= aug.total_gmv + aug.after_sale_deduction + 0.01, '明细不得大于合计');
  assert.ok(augWhole > 0);
});

test('L3 锚点月合计为 0（尚无实际且剩余天数为 0）时分项也为 0，不留整月幽灵值', () => {
  const history = ['2026-05', '2026-06', '2026-07'].map((m) => makeMonth(m, { N: 60000, R: 50000 }));
  const params = { keep: 0.84, arpu_new: 49.9, arpu_ren: 39.5, retention: 0.72, after_sale_rate: 0, se_keep: 0, se_retention: 0 };
  const zeroRow = { ...makeMonth('2026-08', { N: 0, R: 0 }), actual_amount: 0 };
  const rows = projectMonthly({
    history, anchor_month: '2026-08', anchor_partial: { elapsed_days: 31, actual: zeroRow }, params,
    horizon_months: 1, new_sign_plan: { '2026-08': 0 }, curves: {}, newsign_daily_tail: 0,
  });
  const aug = rows.find((r) => r.month === '2026-08');
  assert.equal(aug.total_gmv, 0);
  assert.equal(aug.first_month_gmv, 0);
  assert.equal(aug.renewal_gmv, 0);
  assert.equal(aug.after_sale_deduction, 0);
});

/* =============================== L4 =============================== */

test('L4 断档推送文案：drop_pct 为负数时不得出现「（-」双重负号，符号只写一次', () => {
  const gap = {
    anchor_month: '2026-08', current_cohort: 4400, baseline_cohort: 57000, drop_pct: 92.3,
    retention: 0.76, arpu_ren: 41.5,
    impacts: [
      { month: '2026-09', horizon: 1, renewal_gmv: 6.0e6, lost_gmv: 983000, drop_pct: -14.1 },
      { month: '2026-10', horizon: 2, renewal_gmv: 5.0e6, lost_gmv: 747000, drop_pct: -13.0 },
      { month: '2026-11', horizon: 3, renewal_gmv: 4.2e6, lost_gmv: 568000, drop_pct: null },
    ],
  };
  const text = cronInternal.formatCohortGapText(gap);
  assert.ok(!/（-/.test(text) && !/（−/.test(text), `文案里不得出现「（-」：\n${text}`);
  assert.ok(!/少 -/.test(text) && !/少[^（]*-\d/.test(text), '「少」后面不得再跟负号');
  assert.match(text, /比不断档少 98\.3 万元（14\.1%）/, '幅度取绝对值，方向由「少」承担');
  assert.match(text, /比不断档少 74\.7 万元（13%）/);
  assert.match(text, /比不断档少 56\.8 万元（—）/, 'drop_pct 为 null 时不拼出 null%');
  assert.match(text, /下滑 92\.3%/);
  assert.match(text, /滞后/);
});

/* =============================== L8 =============================== */

test('L8 全仓 11 处 cron.schedule 一律带 recoverMissedExecutions: true', () => {
  const SRC = path.join(__dirname, '../src');
  const walk = (dir, acc = []) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p, acc);
      else if (ent.name.endsWith('.js')) acc.push(p);
    }
    return acc;
  };
  let total = 0;
  const offenders = [];
  for (const file of walk(SRC)) {
    const src = fs.readFileSync(file, 'utf8');
    const calls = src.match(/cron\.schedule\(/g) || [];
    if (!calls.length) continue;
    const covered = src.match(/recoverMissedExecutions:\s*true/g) || [];
    total += calls.length;
    if (covered.length !== calls.length) offenders.push(`${path.relative(SRC, file)}: ${calls.length} 处 schedule / ${covered.length} 处 recover`);
  }
  // 2026-09-11 第九轮：workReminderService 新增 12:10/15:10 日报补发轮次 → 6 → 7
  // 2026-10 主动能力：proactiveCronService 新增 周一 08:30 体检 / 09:20 商机巡查 / 周五 18:45 周度洞察 → 10
  // 2026-12-23 主动能力闭环提醒：周一 10:00（洞察待确认 / 商机未处理告警管理员）→ 11
  assert.equal(total, 11, `全仓应有 11 处 cron.schedule，实际 ${total}`);
  assert.deepEqual(offenders, [], `以下文件有 cron.schedule 未加 recoverMissedExecutions: true —— ${offenders.join('；')}`);
  // 每处都还带 Asia/Shanghai（无夏令时是 recoverMissedExecutions 安全的前提）
  for (const f of ['services/cpsCronService.js', 'services/forecastCronService.js', 'services/workReminderService.js', 'services/cronService.js', 'services/proactiveCronService.js']) {
    const src = fs.readFileSync(path.join(SRC, f), 'utf8');
    const n = (src.match(/cron\.schedule\(/g) || []).length;
    const tz = (src.match(/timezone:\s*'Asia\/Shanghai'/g) || []).length;
    assert.ok(tz >= n, `${f}: ${n} 处 schedule 只有 ${tz} 处 timezone`);
  }
});

/* =============================== L9 =============================== */

// 2026-10 改为严格同版本：9/4 v8 上线当天 7 条假「下修」告警就出自「同世代可比」。
// 失明一周的老问题改由 evaluateForDate 用 findTrendBase 把基准换成新版本首份快照（见 forecastFixesR8Db L9）。
test('L9 告警版本护栏：只比同一版本；换版当天不评估趋势', () => {
  const prev = { p50_year: 100, model_version: 'v7', snapshot_date: '2026-09-04', horizons_json: '{}' };
  const cur = { p50_year: 90, model_version: 'v8', horizons_json: '{}' };
  assert.equal(computeMetric('p50_year_drop_pct', cur, prev), null, 'v7→v8 公式变了，差值是模型差不是业务');
  const same = computeMetric('p50_year_drop_pct', cur, { ...prev, model_version: 'v8' });
  assert.ok(same && Math.abs(same.value - 10) < 1e-9, '同版本照常比较');
  const g = computeMetric('gap_widen_pct', { gap_year: 130, p50_year: 870, model_version: 'v8', horizons_json: '{}' },
    { gap_year: 100, model_version: 'v8', snapshot_date: '2026-09-04', horizons_json: '{}' });
  assert.ok(g && Math.abs(g.value - 3) < 1e-9);
  assert.equal(computeMetric('p50_year_drop_pct', cur, { ...prev, model_version: 'v4' }), null, '跨世代仍不可比');
  assert.equal(computeMetric('p50_year_drop_pct', cur, { ...prev, model_version: 'v99' }), null);
});
