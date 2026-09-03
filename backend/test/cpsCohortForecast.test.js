/**
 * CPS 月度队列预测模型测试（2026-09-03 预测升级一期）
 * ------------------------------------------------------------------
 * 锁死四件事：
 *  1. 用户 2026-09-03 拍板的口径能被逐项复现（首月 = N×keep×49.9，续费 = C×r^k×ARPU_ren）；
 *  2. 池补水量纲修正后，8 月场景的缺口回到「百万级/月」，而不是旧版恒为 1 的"无缺口"；
 *  3. 参数校准与区间来源可核对（interval_source = param_sensitivity，不是拍的常数）；
 *  4. 队列断档能在断档当月被检出，并算得出未来 1/2/3 个月的续费跌幅。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.NODE_ENV = process.env.NODE_ENV || 'test';

const { _internal, CPS_COHORT_MODEL_VERSION } = require('../src/services/cpsCohortForecastService');
const {
  addMonths, monthDiff, daysInMonth, monthEnd, parseIds, standardError,
  retentionFromPoolRecursion, calibrateParams, projectMonthly, attachSensitivityBand,
  survivalAt, buildCohortCurves, evaluateCohortGap, normalizeScenario, scenarioFactor, rollupQuarters,
} = _internal;
const { _internal: fcInternal } = require('../src/services/cpsForecastService');
const { poolInflowRatio } = fcInternal;

/* --------------------------- 造数工具 --------------------------- */
// 一个"规矩"的月：新签 N 单、退款 (1-keep)N、续费 R 单，单价固定，售后退款按比例
function makeMonth(month, { N, keep = 0.84, R, arpuNew = 49.9, arpuRen = 39.5, asRate = 0 }) {
  const refunds = Math.round(N * (1 - keep));
  const afterSale = Math.round((N + R) * asRate);
  const newAmt = N * arpuNew;
  const renAmt = R * arpuRen;
  const blend = (N + R) > 0 ? (newAmt + renAmt) / (N + R) : arpuRen;
  return {
    month,
    new_sign_count: N,
    new_refund_count: refunds,
    new_sign_amount: newAmt,
    new_refund_amount: refunds * arpuNew,
    renewal_count: R,
    renewal_refund_count: 0,
    renewal_amount: renAmt,
    renewal_refund_amount: 0,
    after_sale_refund_count: afterSale,
    actual_amount: newAmt + renAmt - afterSale * blend,
    day_count: daysInMonth(month),
  };
}

/* =============================== 日期工具 =============================== */

test('月份工具：加减/相差/月末/月天数', () => {
  assert.equal(addMonths('2026-08', 1), '2026-09');
  assert.equal(addMonths('2026-12', 1), '2027-01');
  assert.equal(addMonths('2026-01', -1), '2025-12');
  assert.equal(monthDiff('2026-05', '2026-08'), 3);
  assert.equal(monthDiff('2026-08', '2026-05'), -3);
  assert.equal(daysInMonth('2026-02'), 28);
  assert.equal(daysInMonth('2026-08'), 31);
  assert.equal(monthEnd('2026-09'), '2026-09-30');
});

test('parseIds 只接受正整数（NaN 进 where 在 SQLite 上是 500）', () => {
  assert.deepEqual(parseIds('1,2,3'), [1, 2, 3]);
  assert.deepEqual(parseIds('abc'), []);
  assert.deepEqual(parseIds('0,-1,1.5,2'), [2]);
  assert.deepEqual(parseIds(''), []);
  assert.deepEqual(parseIds(undefined), []);
  assert.deepEqual(parseIds(['4', 'x', 5]), [4, 5]);
  assert.deepEqual(parseIds('1e999'), []);   // Infinity 不是整数
});

/* =============================== 队列公式 =============================== */

test('用户口径复现：首月 GMV = N × keep × 49.9（不再乘 0.8 二次折扣）', () => {
  // 一个只有一个月历史的最小场景：把售后率设 0，total_gmv 就应精确等于 首月 + 续费
  const history = [makeMonth('2026-07', { N: 10000, keep: 0.83, R: 0 })];
  const params = {
    keep: 0.83, arpu_new: 49.9, arpu_ren: 39.5, retention: 0.7,
    after_sale_rate: 0, se_keep: 0, se_retention: 0,
  };
  const rows = projectMonthly({
    history, anchor_month: '2026-07', anchor_partial: null, params,
    horizon_months: 1, new_sign_plan: { '2026-08': 10000 }, curves: {},
  });
  const aug = rows.find((r) => r.month === '2026-08');
  // 首月 = 10000 × 0.83 × 49.9 = 414,170
  assert.ok(Math.abs(aug.first_month_gmv - 414170) < 1, `首月应为 414170，实际 ${aug.first_month_gmv}`);
  assert.equal(aug.surviving_cohort, 8300, '存活队列 = N × keep');
  // 明确不是 40 那个已作废的口径（10000×0.83×40 = 332,000）
  assert.ok(Math.abs(aug.first_month_gmv - 332000) > 1000, '「40」口径已作废，不得复现');
});

test('用户口径复现：第 k 期续费单 = N × keep × r^k，月 GMV = 首月 + Σ 各期续费额', () => {
  const N = 10000, keep = 0.8, r = 0.7, arpuNew = 49.9, arpuRen = 40;
  // 7 月一个队列，7 月续费单为 0（干净场景，传承池 = 0）
  const history = [makeMonth('2026-07', { N, keep, R: 0, arpuNew, arpuRen })];
  const params = { keep, arpu_new: arpuNew, arpu_ren: arpuRen, retention: r, after_sale_rate: 0, se_keep: 0, se_retention: 0 };
  const plan = { '2026-08': 0, '2026-09': 0, '2026-10': 0 };
  const rows = projectMonthly({
    history, anchor_month: '2026-07', anchor_partial: null, params,
    horizon_months: 3, new_sign_plan: plan, curves: {},
  });
  const C = N * keep;                       // 8000
  const by = Object.fromEntries(rows.map((x) => [x.month, x]));
  // 第 1 期：8000 × 0.7 = 5600 单 × 40 = 224,000
  assert.equal(by['2026-08'].renewal_count, Math.round(C * r));
  assert.ok(Math.abs(by['2026-08'].renewal_gmv - C * r * arpuRen) < 1);
  // 第 2 期：8000 × 0.49 = 3920 单
  assert.equal(by['2026-09'].renewal_count, Math.round(C * r * r));
  // 第 3 期：8000 × 0.343 = 2744 单
  assert.equal(by['2026-10'].renewal_count, Math.round(C * r ** 3));
  // 月 GMV = 首月 + 续费（售后率为 0 时两者相加就是全部）
  for (const m of ['2026-08', '2026-09', '2026-10']) {
    assert.ok(Math.abs(by[m].total_gmv - (by[m].first_month_gmv + by[m].renewal_gmv)) < 1,
      `${m}: total_gmv 必须等于 首月 + 续费`);
  }
  // 生命周期倍数：几何和 1/(1-r) —— 用户「3.2–3.5 个月回收」对应 r≈0.69–0.71
  assert.ok(Math.abs(1 / (1 - r) - 3.33) < 0.01);
});

test('几何衰减不是 3 个月断崖：第 4 期之后仍有可观贡献', () => {
  const params = { keep: 1, arpu_new: 50, arpu_ren: 40, retention: 0.7, after_sale_rate: 0, se_keep: 0, se_retention: 0 };
  const history = [makeMonth('2026-01', { N: 10000, keep: 1, R: 0 })];
  const plan = {};
  for (let i = 1; i <= 6; i++) plan[addMonths('2026-01', i)] = 0;
  const rows = projectMonthly({
    history, anchor_month: '2026-01', anchor_partial: null, params,
    horizon_months: 6, new_sign_plan: plan, curves: {},
  });
  const p4 = rows.find((r) => r.month === '2026-05');   // 第 4 期
  assert.ok(p4.renewal_count > 2000, `第 4 期仍应有 10000×0.7^4≈2401 单，实际 ${p4.renewal_count}`);
  const p6 = rows.find((r) => r.month === '2026-07');   // 第 6 期
  assert.ok(p6.renewal_count > 1000, '第 6 期仍有长尾，断崖模型会给 0');
});

test('真实队列曲线优先于几何 r^k（cps_renewal_cohorts 有数据时）', () => {
  const curves = buildCohortCurves(
    [
      { cohort_month: '2026-07', period_no: 1, paid_count: 4000 },
      { cohort_month: '2026-07', period_no: 2, paid_count: 3000 },
    ],
    () => 8000,   // 队列规模 8000
  );
  assert.equal(survivalAt(1, 0.7, curves['2026-07']), 0.5, '第 1 期用实测 4000/8000');
  assert.equal(survivalAt(2, 0.7, curves['2026-07']), 0.375, '第 2 期用实测 3000/8000');
  // 观测期之外按该队列自己的末期环比外推（0.375/0.5 = 0.75），不是全局 r
  assert.ok(Math.abs(survivalAt(3, 0.7, curves['2026-07']) - 0.375 * 0.75) < 1e-9);
  // 没有真实曲线的队列仍走几何
  assert.ok(Math.abs(survivalAt(2, 0.7, undefined) - 0.49) < 1e-9);
});

/* =============================== 参数校准 =============================== */

test('池递推法估留存：r = 本月续费单 /（上月续费单 + 上月存活新签）', () => {
  // 构造 r = 0.8 的完美序列
  const r = 0.8, keep = 0.8;
  const months = [{ month: '2026-01', new_sign_count: 10000, new_refund_count: 2000, renewal_count: 50000 }];
  for (let i = 1; i <= 5; i++) {
    const prev = months[i - 1];
    months.push({
      month: addMonths('2026-01', i),
      new_sign_count: 10000,
      new_refund_count: 2000,
      renewal_count: Math.round((prev.renewal_count + prev.new_sign_count * keep) * r),
    });
  }
  const est = retentionFromPoolRecursion(months);
  assert.ok(Math.abs(est.value - r) < 0.01, `应回推出 0.8，实际 ${est.value}`);
  assert.equal(est.source, 'pool_recursion');
  // 样本不足时返回 null，不编造
  assert.equal(retentionFromPoolRecursion(months.slice(0, 2)).value, null);
});

test('参数校准：keep / ARPU 从数据滚算，overrides 会被标注出来', () => {
  const history = [
    makeMonth('2026-06', { N: 68000, keep: 0.84, R: 200000, arpuNew: 49.9, arpuRen: 39.0, asRate: 0.2 }),
    makeMonth('2026-07', { N: 67000, keep: 0.84, R: 220000, arpuNew: 49.9, arpuRen: 40.5, asRate: 0.2 }),
    makeMonth('2026-08', { N: 5000, keep: 0.87, R: 232000, arpuNew: 49.9, arpuRen: 41.5, asRate: 0.2 }),
  ];
  const p = calibrateParams(history, { anchor_month: '2026-08', anchor_complete: true });
  assert.ok(Math.abs(p.arpu_new - 49.9) < 0.2, `首单 ARPU 应落在 49.9 附近，实际 ${p.arpu_new}`);
  assert.ok(Math.abs(p.arpu_ren - 41.5) < 0.2, `续费 ARPU 取最近一月，实际 ${p.arpu_ren}`);
  assert.ok(p.keep > 0.8 && p.keep < 0.9, `keep 应落在实测 0.83–0.87 区间，实际 ${p.keep}`);
  assert.equal(p.source, 'calibrated');
  assert.deepEqual(p.overrides_applied, []);
  assert.ok(p.after_sale_rate > 0.15, '售后率必须被滚算出来，否则看板口径对不上');

  const ov = calibrateParams(history, { anchor_month: '2026-08', anchor_complete: true, overrides: { keep: 0.8, retention: 0.69 } });
  assert.equal(ov.keep, 0.8);
  assert.equal(ov.retention, 0.69);
  assert.equal(ov.source, 'override');
  assert.deepEqual(ov.overrides_applied.sort(), ['keep', 'retention']);
  assert.equal(ov.retention_source, 'override');
  assert.ok(Math.abs(ov.lifetime_months - 1 / (1 - 0.69)) < 0.02, '生命周期倍数 = 1/(1−r)，必须摆出来');
});

test('参数不全时只给历史，不编造未来（诚实规则）', () => {
  const history = [makeMonth('2026-07', { N: 1000, keep: 0.8, R: 100 })];
  const rows = projectMonthly({
    history, anchor_month: '2026-07', anchor_partial: null,
    params: { keep: null, arpu_new: null, arpu_ren: null, retention: null, after_sale_rate: 0 },
    horizon_months: 3, new_sign_plan: {}, curves: {},
  });
  assert.equal(rows.length, 1, '参数缺失时不得产出任何预测月');
  assert.equal(rows[0].is_actual, true);
});

/* =============================== 区间 =============================== */

test('区间来自参数敏感度（keep 与 r 各 ±1 个标准误），不是拍脑袋的常数', () => {
  const history = [
    makeMonth('2026-06', { N: 68000, keep: 0.84, R: 200000 }),
    makeMonth('2026-07', { N: 67000, keep: 0.83, R: 210000 }),
    makeMonth('2026-08', { N: 66000, keep: 0.85, R: 220000 }),
  ];
  const params = {
    keep: 0.84, arpu_new: 49.9, arpu_ren: 40, retention: 0.8, after_sale_rate: 0.2,
    se_keep: 0.01, se_retention: 0.02,
  };
  const input = { history, anchor_month: '2026-08', anchor_partial: null, params, horizon_months: 3, new_sign_plan: {}, curves: {} };
  const banded = attachSensitivityBand(projectMonthly(input), input);
  const future = banded.filter((r) => !r.is_actual);
  for (const row of future) {
    assert.ok(row.p25 <= row.total_gmv && row.total_gmv <= row.p75, `${row.month} p50 必须落在区间内`);
    assert.ok(row.p75 > row.p25, `${row.month} 区间不得塌成一点`);
  }
  // 越远的月份，留存不确定性复利越大 → 相对带宽必须变宽
  const width = (r) => (r.p75 - r.p25) / r.total_gmv;
  assert.ok(width(future[2]) > width(future[0]), '长周期带宽必须更宽');
  // 历史月不抖动
  const actualRow = banded.find((r) => r.is_actual);
  assert.equal(actualRow.p25, actualRow.p75, '已发生的月份不得有区间');
});

/* =============================== 池补水量纲 =============================== */

test('池补水量纲修正：按月算，8 月场景缺口回到百万级/月', () => {
  // 生产实测口径（2026-09-02 锚点，全渠道）：
  //   续费净日均 238,913 元/日、新签单日均 ≈ 162 单/日（8 月 5032 单 / 31 天）、
  //   keep 0.874、续费 ARPU 41.5、月留存 0.72
  const model = {
    monthly_retention: 0.72,
    renewal_daily: 238913,
    newsign_count_daily: 5032 / 31,
    keep: 0.874,
    arpu_renewal: 41.5,
  };
  const needMonthly = model.renewal_daily * 30 * (1 - model.monthly_retention);
  const supplyMonthly = model.newsign_count_daily * 30 * model.keep * model.monthly_retention * model.arpu_renewal;
  const gap = needMonthly - supplyMonthly;

  assert.ok(needMonthly > 1.9e6 && needMonthly < 2.1e6, `维持池子每月需求应 ≈198 万，实际 ${(needMonthly / 1e4).toFixed(1)} 万`);
  assert.ok(supplyMonthly < 2e5, `8 月新签只能补十几万，实际 ${(supplyMonthly / 1e4).toFixed(1)} 万`);
  assert.ok(gap > 1.6e6 && gap < 2.0e6, `缺口应 ≈180 万/月，实际 ${(gap / 1e4).toFixed(1)} 万`);

  // 修正后的补水比必须显著小于 1 —— 旧版恒为 1，衰减从未触发
  const ratio = poolInflowRatio(model, 1);
  assert.ok(ratio < 0.15, `8 月补水比应远小于 1，实际 ${ratio}`);

  // 旧的按日口径（错误量纲）：需求被低估约 20-26 倍，比值必然被顶到 1
  const dailyRet = Math.pow(model.monthly_retention, 1 / 30);
  const oldNeedDaily = model.renewal_daily * (1 - dailyRet);
  const oldRatio = Math.min(1, 12148 / oldNeedDaily);   // 12148 = 生产实测新签金额日均
  assert.equal(oldRatio, 1, '旧口径必然恒为 1（这正是本次修复的缺陷）');
  assert.ok(needMonthly / (oldNeedDaily * 30) > 15, '按月口径的需求应比旧的按日口径高一个量级以上');
});

test('池补水比：新签维持在稳态水平时回到 1，参数缺失时退化为不衰减', () => {
  const r = 0.72, arpuRen = 40, keep = 0.85, renewalDaily = 200000;
  // 稳态所需的新签单/日：need = supply
  const need = renewalDaily * 30 * (1 - r);
  const steadyCountDaily = need / (30 * keep * r * arpuRen);
  const model = { monthly_retention: r, renewal_daily: renewalDaily, newsign_count_daily: steadyCountDaily, keep, arpu_renewal: arpuRen };
  assert.ok(Math.abs(poolInflowRatio(model, 1) - 1) < 1e-6, '稳态新签应给出补水比 1');
  assert.ok(poolInflowRatio(model, 0) === 0, '停投时补水比为 0');
  // 缺参数（老调用方 / 单测精简 model）：返回 1，即维持"不衰减"的旧行为，不静默假装算过
  assert.equal(poolInflowRatio({ monthly_retention: r, renewal_daily: renewalDaily }, 1), 1);
  assert.equal(poolInflowRatio({ monthly_retention: null, renewal_daily: renewalDaily }, 1), 1);
});

/* =============================== 断档告警 =============================== */

test('队列断档：新签下滑 ≥40% 触发，并算出未来 1/2/3 个月的续费跌幅', () => {
  // 8 月场景：前 3 月存活队列 ≈57000，8 月只剩 4400
  const monthly = [
    { month: '2026-05', is_actual: true, surviving_cohort: 59000, renewal_gmv: 7.1e6 },
    { month: '2026-06', is_actual: true, surviving_cohort: 57000, renewal_gmv: 7.6e6 },
    { month: '2026-07', is_actual: true, surviving_cohort: 56000, renewal_gmv: 8.4e6 },
    { month: '2026-08', is_actual: false, is_partial: true, surviving_cohort: 4400, renewal_gmv: 9.0e6 },
    { month: '2026-09', is_actual: false, surviving_cohort: 4400, renewal_gmv: 7.5e6 },
    { month: '2026-10', is_actual: false, surviving_cohort: 4400, renewal_gmv: 6.2e6 },
    { month: '2026-11', is_actual: false, surviving_cohort: 4400, renewal_gmv: 5.2e6 },
  ];
  const params = { retention: 0.76, arpu_ren: 41.5 };
  const gap = evaluateCohortGap({ monthly, params, anchor_month: '2026-08' });
  assert.ok(gap, '8 月这种塌方必须触发');
  assert.equal(gap.level, 'critical', '下滑 >70% 应为 critical');
  assert.ok(gap.drop_pct > 90, `下滑幅度应 >90%，实际 ${gap.drop_pct}%`);
  assert.equal(gap.impacts.length, 3, '必须给出未来 1/2/3 个月');
  assert.deepEqual(gap.impacts.map((i) => i.horizon), [1, 2, 3]);
  for (const i of gap.impacts) {
    assert.ok(i.lost_gmv > 0, `${i.month} 应算出缺口金额`);
    assert.ok(i.drop_pct < 0, `${i.month} 跌幅应为负数（相对不断档的反事实）`);
  }
  // 第 1 个月的缺口最大（第 1 期是队列贡献最大的一期），之后按 r 递减
  assert.ok(gap.impacts[0].lost_gmv > gap.impacts[1].lost_gmv);
  assert.ok(gap.impacts[1].lost_gmv > gap.impacts[2].lost_gmv);
});

test('队列断档：小幅波动不报，历史不足 3 个月不报，量级太小不报', () => {
  const params = { retention: 0.76, arpu_ren: 41.5 };
  const mild = [
    { month: '2026-05', is_actual: true, surviving_cohort: 50000, renewal_gmv: 1e6 },
    { month: '2026-06', is_actual: true, surviving_cohort: 50000, renewal_gmv: 1e6 },
    { month: '2026-07', is_actual: true, surviving_cohort: 50000, renewal_gmv: 1e6 },
    { month: '2026-08', is_actual: false, surviving_cohort: 40000, renewal_gmv: 1e6 },
    { month: '2026-09', is_actual: false, surviving_cohort: 40000, renewal_gmv: 1e6 },
  ];
  assert.equal(evaluateCohortGap({ monthly: mild, params, anchor_month: '2026-08' }), null, '下滑 20% 不该报');

  const short = mild.slice(2);
  assert.equal(evaluateCohortGap({ monthly: short, params, anchor_month: '2026-08' }), null, '历史不足 3 个月不该报');

  const tiny = mild.map((m) => ({ ...m, surviving_cohort: m.is_actual ? 500 : 10 }));
  assert.equal(evaluateCohortGap({ monthly: tiny, params, anchor_month: '2026-08' }), null, '基线量级太小不该报（噪声）');
});

test('队列断档：下滑 40–70% 为 warning', () => {
  const params = { retention: 0.76, arpu_ren: 41.5 };
  const monthly = [
    { month: '2026-05', is_actual: true, surviving_cohort: 50000, renewal_gmv: 1e6 },
    { month: '2026-06', is_actual: true, surviving_cohort: 50000, renewal_gmv: 1e6 },
    { month: '2026-07', is_actual: true, surviving_cohort: 50000, renewal_gmv: 1e6 },
    { month: '2026-08', is_actual: false, surviving_cohort: 25000, renewal_gmv: 1e6 },
    { month: '2026-09', is_actual: false, surviving_cohort: 25000, renewal_gmv: 1e6 },
  ];
  const gap = evaluateCohortGap({ monthly, params, anchor_month: '2026-08' });
  assert.ok(gap);
  assert.equal(gap.level, 'warning');
  assert.equal(gap.drop_pct, 50);
});

/* =============================== 风控暂停情景 =============================== */

test('风控暂停 → 恢复：暂停期归零、恢复按比例、爬坡回满', () => {
  const sc = normalizeScenario({ pause_from: '2026-10', pause_months: 2, pause_ratio: 0, resume_ratio: 0.5, resume_ramp_months: 2 }, '2026-09');
  assert.ok(sc);
  assert.equal(scenarioFactor(sc, '2026-09'), 1, '暂停前不受影响');
  assert.equal(scenarioFactor(sc, '2026-10'), 0, '暂停首月');
  assert.equal(scenarioFactor(sc, '2026-11'), 0, '暂停次月');
  const first = scenarioFactor(sc, '2026-12');
  assert.ok(first > 0.5 && first < 1, `恢复首月应在 resume_ratio 与 1 之间，实际 ${first}`);
  assert.equal(scenarioFactor(sc, '2027-02'), 1, '爬坡结束回到 100%');
  // 非法参数一律回退到"无情景"，不静默造一个半成品
  assert.equal(normalizeScenario({ pause_from: 'x' }, '2026-09'), null);
  assert.equal(normalizeScenario({}, '2026-09'), null);
  // 越界裁剪
  const cl = normalizeScenario({ pause_from: '2026-10', pause_months: 999, pause_ratio: -3, resume_ratio: 99 }, '2026-09');
  assert.equal(cl.pause_months, 24);
  assert.equal(cl.pause_ratio, 0);
  assert.equal(cl.resume_ratio, 3);
});

/* =============================== 汇总与版本 =============================== */

test('季度/年度汇总：缺月必须显式标出来，不当成 0', () => {
  const monthly = [
    { month: '2026-07', is_actual: true, total_gmv: 100, p25: 100, p75: 100 },
    { month: '2026-08', is_actual: true, total_gmv: 100, p25: 100, p75: 100 },
    { month: '2026-09', is_actual: false, total_gmv: 100, p25: 90, p75: 110 },
    { month: '2026-10', is_actual: false, total_gmv: 100, p25: 90, p75: 110 },
  ];
  const qs = rollupQuarters(monthly);
  const byKey = Object.fromEntries(qs.map((q) => [q.key, q]));
  assert.equal(byKey.current_quarter.months_covered, 3, 'Q3 三个月齐');
  assert.equal(byKey.current_quarter.complete, true);
  assert.equal(byKey.next_quarter.months_covered, 1, 'Q4 只有 10 月');
  assert.equal(byKey.next_quarter.complete, false, '缺月必须标 incomplete，不能把缺口当 0 报出去');
  assert.equal(byKey.full_year.actual_months, 2);
});

test('标准误：单点样本回落到相对下限，不给出假精确的零宽区间', () => {
  assert.ok(standardError([0.84], 0.01, 0.84) > 0, '单点样本不得给 0');
  const se = standardError([0.80, 0.84, 0.88], 0.01, 0.84);
  assert.ok(se > 0.01 && se < 0.05, `三点样本的标准误应在合理范围，实际 ${se}`);
});

test('模型子版本号存在且随本文件变更手动 bump（快照据此区分 CPS 与公司级）', () => {
  assert.match(CPS_COHORT_MODEL_VERSION, /^cohort-v\d+\.\d+$/);
});
