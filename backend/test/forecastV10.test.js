/**
 * 经营预测 v10（2026-10-12）：先验 + 经验区间 —— 纯函数层
 *  P0-1 全年只累加未来季度的 σ；累计型正向指标 YTD ≥ 目标 →「已锁定」
 *  P0-3 季度切换无断崖：9/30 的「下季度」= 10/1 的「本季度」（无新录入时）
 *  P0-4 先验替代目标回声；零实际按先验持有（待录入）；λ=0 不给本季概率（数据不足）
 *  P1-6 区间/概率来自回放残差，样本不足回落
 *  P1-7 季末补录窗：上季最后录入早于季末 → 按收官公式补齐，不把未补录的天当零
 *  P2-10 公司 GMV = 两部门预测之和
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const dfs = require('../src/services/dashboardForecastService');
const { _internal, computeForecast } = dfs;
const { projectIndicator, normalizeFactors, quarterProbability, survivalAbs, sumProbability } = _internal;
const { getQuarterTimeProgress } = require('../src/utils/timeProgress');

function ctxAt(iso, extra = {}) {
  const now = new Date(iso);
  const m = now.getMonth();
  const cq = m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
  return {
    now, year: now.getFullYear(), cq, cqIdx: ['Q1', 'Q2', 'Q3', 'Q4'].indexOf(cq),
    qProgress: getQuarterTimeProgress(cq, now.getFullYear(), now) / 100,
    factors: normalizeFactors(extra.factors || {}), ...extra, ...(extra.factors ? { factors: normalizeFactors(extra.factors) } : {}),
  };
}
const H = (r, key) => r.horizons.find((h) => h.key === key);

test('P0-1 全年已锁定：YTD ≥ 全年目标 → 状态 locked、概率 100、区间下沿不低于已确认实际', () => {
  const r = projectIndicator('GMV', '万元', {
    Q1: { target: 300, actual: 700 }, Q2: { target: 300, actual: 600 },
    Q3: { target: 300, actual: 50, as_of: '2026-07-20' }, Q4: { target: 300, actual: 0 },
  }, ctxAt('2026-07-21T18:30:00'));
  const fy = r.achievement.full_year;
  assert.equal(fy.state, 'locked');
  assert.equal(fy.prob_pct, 100);
  assert.equal(r.basis.year_state, 'locked');
  assert.equal(H(r, 'full_year').state, 'locked');
  assert.ok(H(r, 'full_year').p10 >= fy.actual_ytd - 1e-6, '已发生的实际不会再「没发生」');
  assert.ok(H(r, 'full_year').p50 > fy.actual_ytd, '目标达成后仍继续预测全年收官');
  const adjusted = projectIndicator('GMV', '万元', {
    Q1: { target: 300, actual: 700 }, Q2: { target: 300, actual: 600 },
    Q3: { target: 300, actual: 50, as_of: '2026-07-20' }, Q4: { target: 300, actual: 0 },
  }, ctxAt('2026-07-21T18:30:00', { factors: { scenario: 'optimistic' } }));
  assert.equal(adjusted.achievement.full_year.state, 'locked');
  assert.ok(H(adjusted, 'full_year').p50 > H(r, 'full_year').p50, '达成状态不冻结情景预测');

});

test('P0-1 全年 σ 只来自未来季度：σ_year = √(σ_Q3² + σ_Q4²)，已完结季度不计', () => {
  const r = projectIndicator('GMV', '万元', {
    Q1: { target: 400, actual: 38000 }, Q2: { target: 400, actual: 420 },
    Q3: { target: 400, actual: 200, as_of: '2026-08-14' }, Q4: { target: 400, actual: 0 },
  }, ctxAt('2026-08-15T18:30:00'));
  const qp = Object.fromEntries(r.quarter_projection.map((q) => [q.quarter, q]));
  assert.equal(qp.Q1.p25, null, '已完结季度没有区间');
  assert.equal(qp.Q2.p25, null);
  const sig = (q) => qp[q].value * Math.log(qp[q].p75 / qp[q].value) / 0.6745;
  const expected = 0.6745 * Math.sqrt(sig('Q3') ** 2 + sig('Q4') ** 2);
  const half = H(r, 'full_year').p75 - H(r, 'full_year').p50;
  assert.ok(Math.abs(half - expected) < 0.05, `全年半宽 ${half} 应 = 未来季度合成 ${expected}`);
  assert.ok(H(r, 'full_year').interval_pct < 1, '全年 3.9 万里只有 ~600 未定：相对区间应很窄');
});

test('P0-4 季初不再回声目标：先验来自上季实际（w=0），且 λ=0 时不给本季概率', () => {
  const r = projectIndicator('GMV', '万元', {
    Q2: { target: 1000, actual: 2000 }, Q3: { target: 1000, actual: 80, as_of: '2026-07-05' },
  }, ctxAt('2026-07-06T18:30:00'));
  assert.equal(r.basis.prior.anchor_quarter, 'Q2');
  assert.equal(r.basis.prior.value, 2000, '无环比对 → 先验 = 上季实际');
  assert.ok(H(r, 'current_quarter').p50 > 1500, `p50 不该回声目标 1000（实际 ${H(r, 'current_quarter').p50}）`);
  assert.equal(r.basis.quarter_state, 'insufficient');
  assert.equal(r.achievement.current_quarter, null);
  assert.equal(r.achievement.current_quarter_state.state, 'insufficient');
});

test('P0-4 零实际：先验原样持有，标待录入，10/1→10/7 数值不动', () => {
  const perQ = { Q3: { target: 300, actual: 440, as_of: '2026-10-08' }, Q4: { target: 350, actual: 0 } };
  const d1 = projectIndicator('净利润', '万元', perQ, ctxAt('2026-10-01T18:30:00'));
  const d7 = projectIndicator('净利润', '万元', perQ, ctxAt('2026-10-07T18:30:00'));
  assert.equal(d1.basis.quarter_state, 'pending_entry');
  assert.equal(H(d1, 'current_quarter').p50, H(d7, 'current_quarter').p50, '国庆 7 天不再每天掉 t/92');
  assert.equal(H(d1, 'current_quarter').p50, 440);
  assert.equal(d1.achievement.current_quarter, null, '待录入不给本季概率');
  assert.equal(d1.achievement.current_quarter_state.reason, '本季还没有录入，暂按先验');
});

test('P0-3 季度切换：9/30 的「下季度」与 10/1 的「本季度」同一个数（季末补录窗内）', () => {
  const perQ = {
    Q1: { target: 900, actual: 2356 }, Q2: { target: 1500, actual: 1820 },
    Q3: { target: 1976, actual: 1495, as_of: '2026-09-24' }, Q4: { target: 1891, actual: 0 },
  };
  const sep30 = projectIndicator('GMV', '万元', perQ, ctxAt('2026-09-30T18:30:00'));
  const oct1 = projectIndicator('GMV', '万元', perQ, ctxAt('2026-10-01T18:30:00'));
  const next = H(sep30, 'next_quarter').p50;
  const cur = H(oct1, 'current_quarter').p50;
  assert.ok(Math.abs(cur - next) / next < 0.001, `切换跳变应≈0（${next} → ${cur}）`);
  assert.ok(oct1.basis.backfill && oct1.basis.backfill.quarter === 'Q3', '10/1 时 Q3 处于补录窗');
  assert.ok(Math.abs(oct1.basis.backfill.projected - H(sep30, 'current_quarter').p50) < 0.01, 'Q3 补齐值 = 9/30 的本季收官');
  assert.ok(Math.abs(H(oct1, 'full_year').p50 - H(sep30, 'full_year').p50) < 0.5, '全年数也不跳');
});

test('P1-7 补录窗外按录入值；补录进来后不再外推', () => {
  const late = projectIndicator('GMV', '万元', {
    Q3: { target: 1000, actual: 900, as_of: '2026-09-24' }, Q4: { target: 1000, actual: 50, as_of: '2026-10-11' },
  }, ctxAt('2026-10-15T18:30:00'));
  assert.equal(late.basis.backfill, null, '季度结束超过 10 天：录入值即最终');
  const done = projectIndicator('GMV', '万元', {
    Q3: { target: 1000, actual: 980, as_of: '2026-10-08' }, Q4: { target: 1000, actual: 0 },
  }, ctxAt('2026-10-09T18:30:00'));
  assert.equal(done.basis.backfill, null, '季末之后已有录入：视为补录完成');
  const q3 = done.quarter_projection.find((q) => q.quarter === 'Q3');
  assert.equal(q3.value, 980);
});

test('P0-3 环比收缩：1 个环比对按 g·1/5，<3 对不复利（情景加成只外推一步）', () => {
  const r = projectIndicator('GMV', '万元', {
    Q1: { target: 100, actual: 100 }, Q2: { target: 100, actual: 200, as_of: '2026-06-28' },
  }, ctxAt('2026-07-15T18:30:00'));
  assert.equal(r.basis.qoq_pairs, 1);
  assert.equal(r.basis.hist_qoq_pct, 100);
  assert.equal(r.basis.hist_qoq_shrunk_pct, 20);
  assert.equal(r.basis.qoq_compound, false);
  const opt = projectIndicator('GMV', '万元', {
    Q1: { target: 100, actual: 100, as_of: '2026-03-30' }, Q2: { target: 100, actual: 60, as_of: '2026-05-20' },
  }, ctxAt('2026-05-21T18:30:00', { factors: { scenario: 'optimistic' } }));
  const q3 = opt.quarter_projection.find((q) => q.quarter === 'Q3').value;
  const q4 = opt.quarter_projection.find((q) => q.quarter === 'Q4').value;
  assert.ok(Math.abs(q3 - q4) < 0.01, `不复利：Q3 与 Q4 同为一步外推（${q3} / ${q4}）`);
  assert.equal(H(opt, 'next_quarter').method, 'manual', '叠加了情景 → 未来周期方法标「手工」');
});

test('比率类指标按水平收官，不再把 3% 累加成 6%', () => {
  const r = projectIndicator('客诉率', '百分比', { Q2: { target: 5, actual: 5 }, Q3: { target: 5, actual: 3, as_of: '2026-08-10' } }, ctxAt('2026-08-15T12:00:00'));
  const p50 = H(r, 'current_quarter').p50;
  assert.ok(p50 > 3 && p50 < 5, `收官应在观测 3 与先验 5 之间（实际 ${p50}）`);
  assert.equal(r.basis.cumulative, false);
});

test('P1-6 经验残差：宽度来自残差、概率按方向、样本不足回落对数正态', () => {
  const zs = Array.from({ length: 201 }, (_, i) => (i / 200) * 3);   // 均匀分布的标准化 |r|
  const w = { h50: 0.1, h80: 0.2, zs, source: 'empirical' };
  const hi = quarterProbability(100, 80, w);
  const mid = quarterProbability(100, 100, w);
  const lo = quarterProbability(100, 130, w);
  assert.ok(hi.prob_pct > mid.prob_pct && mid.prob_pct > lo.prob_pct, '目标越高概率越低');
  assert.ok(Math.abs(mid.prob_pct - 50) < 1, 'p50 = 目标 → 约 50%');
  assert.equal(hi.prob_method, 'empirical');
  assert.ok(hi.prob_pct <= 99 && lo.prob_pct >= 1, '经验概率不取 0/100');
  const lower = quarterProbability(100, 80, w, 'lower_better');
  assert.ok(Math.abs(lower.prob_pct + hi.prob_pct - 100) < 1e-6, '反向指标 = 1 − 正向');
  const fb = quarterProbability(100, 80, { h50: 0.1, h80: 0.2, zs: null, source: 'fallback' });
  assert.equal(fb.prob_method, 'lognormal');
  assert.equal(survivalAbs(0, 0.1, zs), 1);
  assert.ok(survivalAbs(10, 0.1, zs) < 0.01);
  const s = sumProbability(1000, 0, 900);
  assert.equal(s.prob_pct, 100, 'σ=0 时确定');
});

test('P1-6 残差模型：给了就用 empirical，并把回测摘要挂到指标上', () => {
  const resid = { cq: { far: { h50: 0.2, h80: 0.4, n: 30 }, mid: { h50: 0.1, h80: 0.2, n: 30 }, near: { h50: 0.03, h80: 0.06, n: 30 } }, next: { h50: 0.2, h80: 0.35, n: 30 }, zs: null };
  const summary = { label: '2026-Q3', quarter: 'Q3', mape_pct: 3.6, cover50_pct: 52, samples: 92 };
  const r = projectIndicator('GMV', '万元', { Q3: { target: 100, actual: 60, as_of: '2026-08-20' } }, ctxAt('2026-08-21T18:30:00', { resid, backtestSummary: summary }));
  assert.equal(r.basis.interval_source, 'empirical');
  assert.equal(r.basis.days_to_quarter_end, 40);
  const h = H(r, 'current_quarter');
  assert.ok(Math.abs(h.p75 / h.p50 - Math.exp(0.1)) < 0.001, 'mid 桶 h50=0.1');
  assert.equal(r.backtest.mape_pct, 3.6);
  assert.equal(r.basis.backtest.mape_pct, 3.6);
});

function rowsFor({ q3a1 = 1495, q3a2 = 965, q4a1 = 0, q4a2 = 0 } = {}) {
  return [
    { id: 1, dept_id: 1, quarter: 'Q1', year: 2026, indicator_name: 'GMV', unit: '万元', target: 941, actual: 2356 },
    { id: 2, dept_id: 1, quarter: 'Q2', year: 2026, indicator_name: 'GMV', unit: '万元', target: 1514, actual: 1820 },
    { id: 3, dept_id: 1, quarter: 'Q3', year: 2026, indicator_name: 'GMV', unit: '万元', target: 1976, actual: q3a1 },
    { id: 4, dept_id: 1, quarter: 'Q4', year: 2026, indicator_name: 'GMV', unit: '万元', target: 1891, actual: q4a1 },
    { id: 5, dept_id: 2, quarter: 'Q1', year: 2026, indicator_name: 'GMV', unit: '万元', target: 61, actual: 125 },
    { id: 6, dept_id: 2, quarter: 'Q2', year: 2026, indicator_name: 'GMV', unit: '万元', target: 80, actual: 840 },
    { id: 7, dept_id: 2, quarter: 'Q3', year: 2026, indicator_name: 'GMV', unit: '万元', target: 120, actual: q3a2 },
    { id: 8, dept_id: 2, quarter: 'Q4', year: 2026, indicator_name: 'GMV', unit: '万元', target: 120, actual: q4a2 },
    { id: 9, dept_id: 4, quarter: 'Q3', year: 2026, indicator_name: 'GMV', unit: '万元', target: 50, actual: 40 },
  ];
}
const asOfMap = new Map([[1, '2026-03-30'], [2, '2026-06-30'], [3, '2026-09-24'], [4, '2026-04-23'], [5, '2026-03-30'], [6, '2026-06-30'], [7, '2026-09-24'], [8, '2026-06-29'], [9, '2026-09-24']]);
const depts = [{ id: 1, name: '拓展组' }, { id: 2, name: '运营组' }, { id: 4, name: '广告组' }];

test('P2-10 公司 GMV = 拓展组 + 运营组 预测之和（白名单外部门不计）', () => {
  const fc = computeForecast({ rows: rowsFor(), asOfMap, depts, now: new Date('2026-09-10T18:30:00'), year: 2026, residualModel: null });
  const gmv = fc.indicators.find((i) => i.name === 'GMV');
  const part = (id) => fc.dept_groups.find((g) => g.dept_id === id).indicators.find((i) => i.name === 'GMV');
  for (const key of ['current_quarter', 'full_year']) {
    const sum = key === 'current_quarter' ? part(1).current_quarter_close + part(2).current_quarter_close : part(1).full_year + part(2).full_year;
    assert.ok(Math.abs(H(gmv, key).p50 - sum) < 0.05, `${key} 公司 ${H(gmv, key).p50} ≠ 部门和 ${sum}`);
  }
  assert.equal(gmv.basis.composite.length, 2);
  assert.ok(!gmv.basis.composite.some((c) => c.key === 'dept|4'));
});

test('P0-3 公司级切换无断崖（computeForecast 全链路）', () => {
  const at = (iso) => computeForecast({ rows: rowsFor(), asOfMap, depts, now: new Date(iso), year: 2026, residualModel: null }).indicators.find((i) => i.name === 'GMV');
  const sep30 = at('2026-09-30T18:30:00');
  const oct1 = at('2026-10-01T18:30:00');
  const next = H(sep30, 'next_quarter').p50;
  const cur = H(oct1, 'current_quarter').p50;
  assert.ok(Math.abs(cur - next) / next < 0.01, `${next} → ${cur}`);
  assert.equal(oct1.basis.quarter_state, 'pending_entry');
});

test('季度切换说明：季初两周内下发一行解释', () => {
  const fc = computeForecast({ rows: rowsFor(), asOfMap, depts, now: new Date('2026-10-03T18:30:00'), year: 2026, residualModel: null });
  assert.equal(fc.quarter_switch.quarter, 'Q4');
  assert.match(fc.quarter_switch.note, /上季实际/);
  const later = computeForecast({ rows: rowsFor(), asOfMap, depts, now: new Date('2026-11-03T18:30:00'), year: 2026, residualModel: null });
  assert.equal(later.quarter_switch, null);
});

test('路径反解在锁定后标 locked，未锁定时照常给需求环比', () => {
  const r = projectIndicator('GMV', '万元', {
    Q1: { target: 1000, actual: 900 }, Q2: { target: 1000, actual: 950 },
    Q3: { target: 1000, actual: 500, as_of: '2026-08-14' }, Q4: { target: 1000, actual: 0 },
  }, ctxAt('2026-08-15T18:30:00'));
  assert.ok(r.path_to_target);
  assert.ok(!r.path_to_target.locked);
  assert.equal(r.achievement.full_year.state, 'normal');
  assert.ok(r.achievement.full_year.prob_pct > 0 && r.achievement.full_year.prob_pct < 100);
});
