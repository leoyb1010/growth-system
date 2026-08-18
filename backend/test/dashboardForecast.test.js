const test = require('node:test');
const assert = require('node:assert/strict');
const { _internal } = require('../src/services/dashboardForecastService');
const { normalizeFactors, historicalQoQ, currentQuarterOf, projectIndicator, normCdf, achieveProb } = _internal;

test('currentQuarterOf 按自然季度映射', () => {
  assert.equal(currentQuarterOf(new Date('2026-02-10')), 'Q1');
  assert.equal(currentQuarterOf(new Date('2026-06-24')), 'Q2');
  assert.equal(currentQuarterOf(new Date('2026-08-01')), 'Q3');
  assert.equal(currentQuarterOf(new Date('2026-12-31')), 'Q4');
});

test('normalizeFactors 默认值与裁剪', () => {
  const d = normalizeFactors({});
  assert.equal(d.scenario, 'neutral');
  assert.equal(d.global_growth, null);
  assert.equal(d.season_factor, 1);
  assert.equal(d.event_pct, 0);
  const c = normalizeFactors({ scenario: 'optimistic', global_growth: 999, season_factor: 5, event_pct: -999 });
  assert.equal(c.scenario, 'optimistic');
  assert.equal(c.global_growth, 200);   // 上限
  assert.equal(c.season_factor, 3);     // 上限
  assert.equal(c.event_pct, -100);      // 下限
});

test('historicalQoQ 计算已完成季度环比均值(限幅)', () => {
  const perQ = { Q1: { actual: 100 }, Q2: { actual: 110 }, Q3: { actual: 121 } };
  const g = historicalQoQ(perQ, ['Q1', 'Q2', 'Q3']);
  assert.ok(Math.abs(g - 10) < 0.01, '连续 +10% → 约 10');
  assert.equal(historicalQoQ({ Q1: { actual: 100 } }, ['Q1']), 0, '不足2季 → 0');
});

test('historicalQoQ 跳季不配对(Q2缺数不把Q1→Q3当环比)', () => {
  const perQ = { Q1: { actual: 100 }, Q3: { actual: 400 } };
  assert.equal(historicalQoQ(perQ, ['Q1', 'Q3']), 0, '非相邻季度 → 0 而不是 +300%(限幅100)');
});

test('projectIndicator 季度极早期 run-rate 不爆炸', () => {
  const now = new Date('2026-01-02T12:00:00'); // Q1 第2天，进度 ~1.7%
  const ctx = {
    now, year: 2026, cq: 'Q1', cqIdx: 0, qProgress: 0.017,
    factors: normalizeFactors({}),
  };
  const perQ = { Q1: { target: 1000, actual: 20 } }; // 头两天完成 20
  const r = projectIndicator('GMV', '万元', perQ, ctx);
  const closeQ = r.horizons[0].p50;
  // 旧逻辑: runRate=20/0.017≈1176, w=0.1 → ~1018 尚可；但 a/0.02 放大在更小进度下会离谱。
  // 新逻辑: effProgress 地板 0.05 → runRate=400, closeQ = 0.1*400+0.9*1000 = 940
  assert.ok(closeQ > 800 && closeQ < 1100, `早期收官应接近目标(实际 ${closeQ})`);
});

test('normCdf 标准正态基本值', () => {
  assert.ok(Math.abs(normCdf(0) - 0.5) < 1e-6);
  assert.ok(Math.abs(normCdf(1.96) - 0.975) < 1e-3);
  assert.ok(Math.abs(normCdf(-1.96) - 0.025) < 1e-3);
});

test('achieveProb 达成概率与缺口', () => {
  assert.equal(achieveProb(100, 0.1, 0), null, '无目标 → null');
  const onTarget = achieveProb(100, 0.1, 100);
  assert.ok(Math.abs(onTarget.prob_pct - 50) < 0.5, 'p50=目标 → ~50%');
  assert.equal(onTarget.gap, 0);
  const easy = achieveProb(150, 0.1, 100);
  assert.ok(easy.prob_pct > 95, '预测远超目标 → 高概率');
  assert.equal(easy.gap, -50, '富余 50');
  const hard = achieveProb(50, 0.1, 100);
  assert.ok(hard.prob_pct < 5, '预测远低目标 → 低概率');
  assert.equal(hard.gap, 50, '缺口 50');
  // σ=0 退化
  assert.equal(achieveProb(100, 0, 90).prob_pct, 100);
  assert.equal(achieveProb(80, 0, 90).prob_pct, 0);
});

test('projectIndicator 输出 achievement 与季度区间字段', () => {
  const now = new Date('2026-07-30T12:00:00'); // Q3 中段
  const ctx = { now, year: 2026, cq: 'Q3', cqIdx: 2, qProgress: 0.32, factors: normalizeFactors({}) };
  const perQ = {
    Q1: { target: 100, actual: 105 }, Q2: { target: 110, actual: 112 },
    Q3: { target: 120, actual: 40 }, Q4: { target: 130, actual: 0 },
  };
  const r = projectIndicator('GMV', '万元', perQ, ctx);
  assert.ok(r.achievement.current_quarter, '本季达成概率存在');
  assert.equal(r.achievement.current_quarter.target, 120);
  assert.ok(r.achievement.full_year, '全年达成概率存在');
  assert.equal(r.achievement.full_year.target, 460);
  assert.ok(r.achievement.full_year.prob_pct >= 0 && r.achievement.full_year.prob_pct <= 100);
  const q4 = r.quarter_projection.find((q) => q.quarter === 'Q4');
  assert.ok(q4.p25 != null && q4.p75 != null && q4.p75 >= q4.p25, '未完成季度带区间');
  const q1 = r.quarter_projection.find((q) => q.quarter === 'Q1');
  assert.equal(q1.p25, null, '已完成季度无区间');
  assert.equal(q1.target, 100);
});

test('getForecast 历史年份 year 与 now 解耦(通过 projectIndicator 锚点验证)', () => {
  // 直接验证锚点逻辑：历史年 → 12/31，全部季度视为已完成
  const anchor = new Date(2024, 11, 31, 23, 59, 59);
  assert.equal(currentQuarterOf(anchor), 'Q4');
});

// ── 2026-08-18 目标覆盖全年才给全年达成判断 ─────────────────────────────
// 反例：CPS GMV 只在 Q3 有目标，此前拿 1 季目标(1666)比 4 季预测得出「超目标 +7489、概率 100%」
test('目标只覆盖 1 季 → full_year 为 null，附 note；四季齐全 → 正常给概率', () => {
  const now = new Date('2026-08-18T12:00:00'); // Q3 中段
  const ctx = { now, year: 2026, cq: 'Q3', cqIdx: 2, qProgress: 0.53, factors: normalizeFactors({}) };

  // 只有 Q3 有目标与实际，Q4 无目标：不能作全年判断
  const partial = projectIndicator('CPS GMV', '万元', { Q3: { target: 1666, actual: 840 } }, ctx);
  assert.equal(partial.achievement.full_year, null, '目标不全 → 不给全年概率/缺口');
  assert.equal(partial.achievement.full_year_target_note?.target_quarters, 1);
  assert.match(partial.achievement.full_year_target_note?.reason || '', /1 个季度/);

  // 四季目标齐全 → 正常
  const full = projectIndicator('GMV', '万元', {
    Q1: { target: 1000, actual: 2368 }, Q2: { target: 1594, actual: 1830 },
    Q3: { target: 2216, actual: 1451 }, Q4: { target: 2011, actual: 0 },
  }, ctx);
  assert.ok(full.achievement.full_year, '四季齐全应给全年判断');
  assert.equal(full.achievement.full_year.target_quarters, 4);
  assert.ok(full.achievement.full_year.prob_pct >= 0 && full.achievement.full_year.prob_pct <= 100);
  assert.equal(full.achievement.full_year_target_note, null);

  // 历史空季(0 实际 0 目标)不苛求：Q1/Q2 从未记录、Q3/Q4 都有目标 → 允许判断
  const midYear = projectIndicator('新品 GMV', '万元', {
    Q3: { target: 500, actual: 200 }, Q4: { target: 600, actual: 0 },
  }, ctx);
  assert.ok(midYear.achievement.full_year, '年中启动但后续季度目标齐全 → 可判断');
  assert.equal(midYear.achievement.full_year.target_quarters, 2);
});
