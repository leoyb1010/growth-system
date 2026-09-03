/**
 * 二期预测能力:纯函数层测试
 *  - 方向感知达成概率(反向指标)
 *  - 季节系数推导与投影接入
 *  - 达标路径反解(回代验证)
 *  - CPS 日模型覆盖 / 构成法交叉校验已删除（M-9）的防复活守卫
 *  - 准确率回测的日期口径
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { _internal, INDICATOR_DIRECTIONS, directionOf } = require('../src/services/dashboardForecastService');
const { normalizeFactors, projectIndicator, achieveProb, seasonalRatios, applyCpsDailyOverride } = _internal;
const accInternal = require('../src/services/forecastAccuracyService')._internal;

test('directionOf:客诉率为反向指标,未知指标默认正向', () => {
  assert.equal(INDICATOR_DIRECTIONS['客诉率'], 'lower_better');
  assert.equal(directionOf('客诉率'), 'lower_better');
  assert.equal(directionOf('GMV'), 'higher_better');
});

test('achieveProb 方向感知:反向指标低于目标=好', () => {
  const below = achieveProb(5, 0.1, 10, 'lower_better');   // 预计 5,上限 10 → 大概率达成
  const above = achieveProb(15, 0.1, 10, 'lower_better');  // 预计 15,上限 10 → 大概率超标
  assert.ok(below.prob_pct > 90, `低于上限应高概率(实际 ${below.prob_pct})`);
  assert.ok(above.prob_pct < 10, `高于上限应低概率(实际 ${above.prob_pct})`);
  assert.ok(below.gap < 0, '反向 gap = p50 - target,低于上限为负(富余)');
  assert.equal(above.gap, 5, '超标 5');
  // 正向语义不回归
  const fwd = achieveProb(15, 0.1, 10, 'higher_better');
  assert.ok(fwd.prob_pct > 90);
  assert.equal(fwd.gap, -5);
});

test('seasonalRatios:均值归一+clamp,数据不足返回 null', () => {
  const s = seasonalRatios({ Q1: { actual: 100 }, Q2: { actual: 200 }, Q3: { actual: 100 }, Q4: { actual: 100 } });
  assert.ok(Math.abs(s.Q2 - 1.6) < 1e-9, 'Q2 = 200/125');
  assert.ok(Math.abs(s.Q1 - 0.8) < 1e-9);
  assert.equal(seasonalRatios({ Q1: { actual: 100 }, Q2: { actual: 50 } }), null, '不足 3 季 → null');
  assert.equal(seasonalRatios(null), null);
  const extreme = seasonalRatios({ Q1: { actual: 1 }, Q2: { actual: 1000 }, Q3: { actual: 1 }, Q4: { actual: 1 } });
  assert.ok(extreme.Q2 <= 2 && extreme.Q1 >= 0.5, '极端比例被 clamp 到 [0.5,2]');
});

function makeCtx(dateStr) {
  const now = new Date(dateStr);
  const m = now.getMonth();
  const cq = m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
  const { getQuarterTimeProgress } = require('../src/utils/timeProgress');
  return {
    now, year: now.getFullYear(), cq, cqIdx: ['Q1', 'Q2', 'Q3', 'Q4'].indexOf(cq),
    qProgress: getQuarterTimeProgress(cq, now.getFullYear(), now) / 100,
    factors: normalizeFactors({}),
  };
}

test('projectIndicator 季节系数接入:上年同季推导并写进 basis', () => {
  const ctx = { ...makeCtx('2026-08-15T12:00:00'), prevPerQ: { Q1: { actual: 100 }, Q2: { actual: 100 }, Q3: { actual: 100 }, Q4: { actual: 200 } } };
  const perQ = { Q1: { target: 100, actual: 100 }, Q2: { target: 100, actual: 100 }, Q3: { target: 100, actual: 50 }, Q4: { target: 100, actual: 0 } };
  const r = projectIndicator('GMV', '万元', perQ, ctx);
  assert.equal(r.basis.season_source, 'prev_year_actual');
  // 上年 Q4 是 Q3 的 2 倍 → Q4 季节调整应显著 >1(clamp 上限 2)
  assert.ok(r.basis.season_ratios.Q4 > 1.5, `Q4 季节比应≈2(实际 ${r.basis.season_ratios.Q4})`);
  const q4 = r.quarter_projection.find((p) => p.quarter === 'Q4');
  const q3 = r.quarter_projection.find((p) => p.quarter === 'Q3');
  assert.ok(q4.value > q3.value * 1.4, 'Q4 投影应被季节系数抬高');
  // 无上年数据 → 回退
  const r2 = projectIndicator('GMV', '万元', perQ, { ...ctx, prevPerQ: null });
  assert.equal(r2.basis.season_source, 'none');
});

test('path_to_target 反解:回代所需环比后全年合计命中目标', () => {
  const ctx = makeCtx('2026-08-15T12:00:00');
  const perQ = { Q1: { target: 250, actual: 200 }, Q2: { target: 250, actual: 210 }, Q3: { target: 250, actual: 90 }, Q4: { target: 250, actual: 0 } };
  const r = projectIndicator('GMV', '万元', perQ, ctx);
  const p = r.path_to_target;
  assert.ok(p, '有全年目标应产出达标路径');
  assert.equal(p.year_target, 1000);
  assert.ok(p.required_qoq_pct != null && p.feasible, '应可解');
  // 回代:done(Q1+Q2) + closeQ(Q3) + Σ needed = year_target
  const done = 200 + 210;
  const closeQ = r.horizons.find((h) => h.key === 'current_quarter').p50;
  const needed = p.needed_quarters.reduce((s, q) => s + q.value, 0);
  assert.ok(Math.abs(done + closeQ + needed - 1000) < 1, `回代应命中目标(偏差 ${Math.abs(done + closeQ + needed - 1000)})`);
  // 反向指标不做路径
  const inv = projectIndicator('客诉率', '%', perQ, ctx);
  assert.equal(inv.path_to_target, null);
});

test('applyCpsDailyOverride:元→万元覆盖+达成概率重算+日均增量口径', () => {
  const ctx = makeCtx('2026-08-15T12:00:00');
  const perQ = { Q1: { target: 500, actual: 400 }, Q2: { target: 500, actual: 400 }, Q3: { target: 500, actual: 200 }, Q4: { target: 500, actual: 0 } };
  const proj = projectIndicator('CPS GMV', '万元', perQ, ctx);
  const cf = {
    as_of: '2026-08-14',
    horizons: [
      { key: 'current_quarter', baseline: { p25: 4000000000 * 0, p50: 4200000000 / 1000, p75: 4400000000 / 1000 }, confidence: 'high' },
      { key: 'full_year', baseline: { p25: 15000000, p50: 16000000, p75: 17000000 }, confidence: 'medium' },
    ],
  };
  applyCpsDailyOverride(proj, cf);
  const hY = proj.horizons.find((h) => h.key === 'full_year');
  assert.equal(hY.p50, 1600, '1600 万(16000000 元)');
  assert.equal(hY.confidence, 'medium');
  assert.equal(proj.basis.applied_model, 'cps_daily');
  assert.ok(proj.achievement.full_year, '全年达成概率按覆盖后 p50 重算');
  assert.equal(proj.achievement.full_year.target, 2000);
  assert.ok(proj.achievement.full_year.prob_pct < 50, '1600 vs 2000 概率应低');
  assert.equal(proj.path_to_target.model, 'cps_daily');
  assert.ok(proj.path_to_target.required_daily_uplift > 0, '缺口>0 应给日均增量');
  assert.ok(proj.path_to_target.days_left > 100 && proj.path_to_target.days_left < 150, '8/14 到年末约 139 天');
});

test('M-9 构成交叉校验/业务线分摊 已随派生退役删除,不得复活', () => {
  // 2026-09-03 二期：GMV_COMPOSITION 与 DEPT_TOTAL_EXTRA_INDICATORS 自 2026-08-10 双双为空,
  // applyCompositionCheck 与 path_to_target.line_contributions 自那时起从未执行过一条分支,
  // 却让 AI 诊断 prompt 与前端标签位一直宣称「有构成交叉校验」。已整段删除。
  // 若业务恢复构成配置,应先改 utils/gmvComposition.js,再从 git 历史取回这两段并改回本测试。
  assert.equal(_internal.applyCompositionCheck, undefined, '构成校验应已删除,不得再挂回 _internal');
  const src = require('fs').readFileSync(require.resolve('../src/services/dashboardForecastService'), 'utf8');
  assert.ok(!/composition_check\s*=/.test(src), '不得再写出 composition_check 字段');
  assert.ok(!/line_contributions\s*=/.test(src), '不得再写出 line_contributions 字段');
});

test('准确率回测:季度区间与完结判断', () => {
  const { quarterRange, isQuarterCompleted } = accInternal;
  assert.deepEqual(quarterRange('Q3', 2026), { start: '2026-07-01', end: '2026-09-30' });
  assert.equal(isQuarterCompleted('Q2', 2026, new Date('2026-08-08')), true);
  assert.equal(isQuarterCompleted('Q3', 2026, new Date('2026-08-08')), false);
  assert.equal(isQuarterCompleted('Q4', 2025, new Date('2026-08-08')), true);
});
