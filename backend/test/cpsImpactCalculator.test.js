/**
 * 影响金额计算器 · 用 Demo（2026-11-06）里已经核对过的生产数值做断言
 * ------------------------------------------------------------------
 * Demo 的输入：keep 0.866、r 0.7753、ARPU 49.89 / 41.36；11 月新签 38,703、续费单 171,477；
 * 队列模型 P50 基线 2026-11 → 2027-05。Demo 每月按 30 天算，这里同样给 days=30 才能逐位对上。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const calc = require('../src/services/cpsImpactCalculator');

const MONTHS = ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05'];
const BASE = [7538289, 6816197, 6493768, 6243790, 6049981, 5899721, 5783225];
const N0 = 38703;
const R0 = 171477;

function demoBaseline() {
  return {
    rows: MONTHS.map((month, i) => ({
      month, days: 30, is_partial: i === 0,
      base_total: BASE[i], base_new_sign: N0, base_renewal: i === 0 ? R0 : 0,
    })),
    params: { keep: 0.866, retention: 0.7753, arpu_new: 49.89, arpu_ren: 41.36 },
    missing: [],
    source: { model: 'cohort-v1.1' },
  };
}
const wan = (v) => v / 10000;

test('基线情景：5 月 ≈ 578 万，且情景/基线比恒为 1（不凭空造台阶）', () => {
  const r = calc.runScenario(demoBaseline(), { type: 'baseline' });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(wan(r.target.scenario) - 578.3) < 0.5, `实际 ${wan(r.target.scenario)}`);
  for (const m of r.months) assert.equal(m.delta, 0);
});

test('深圳指尖恢复常态（+913.5 单/日）→ 5 月约 +301 万', () => {
  const r = calc.runScenario(demoBaseline(), { type: 'channel_restore', current_daily: 0, normal_daily: 913.5 });
  assert.equal(r.ok, true);
  assert.equal(r.from_month, '2026-12', '锚点月是半月，默认从第一个完整月起');
  assert.ok(Math.abs(wan(r.target.delta) - 301.1) < 0.5, `实际 ${wan(r.target.delta)}`);
  assert.equal(r.months[0].delta, 0, '锚点月不受情景影响');
});

test('全局日均新签 2,500 → 5 月约 977 万', () => {
  const r = calc.runScenario(demoBaseline(), { type: 'total_daily', daily: 2500 });
  assert.ok(Math.abs(wan(r.target.scenario) - 977.1) < 0.5, `实际 ${wan(r.target.scenario)}`);
});

test('通道风控重演 ×0.07 → 5 月约 183 万', () => {
  const r = calc.runScenario(demoBaseline(), { type: 'global_factor', factor: 0.07 });
  assert.ok(Math.abs(wan(r.target.scenario) - 182.8) < 0.5, `实际 ${wan(r.target.scenario)}`);
});

test('渠道调整到 X 单/日：与「恢复常态」同一套递推', () => {
  const a = calc.runScenario(demoBaseline(), { type: 'channel_daily', current_daily: 0, target_daily: 913.5 });
  const b = calc.runScenario(demoBaseline(), { type: 'channel_restore', current_daily: 0, normal_daily: 913.5 });
  assert.equal(a.target.delta, b.target.delta);
});

test('from_month 可指定，之前的月份保持基线', () => {
  const r = calc.runScenario(demoBaseline(), { type: 'total_daily', daily: 2500, from_month: '2027-02' });
  assert.equal(r.months.find((m) => m.month === '2027-01').delta, 0);
  assert.ok(r.months.find((m) => m.month === '2027-02').delta > 0);
});

test('参数缺失返回 null 并说明缺什么，不用默认值顶替', () => {
  const b = demoBaseline();
  b.params.retention = null;
  b.missing = calc.missingParams(b.params);
  const r = calc.runScenario(b, { type: 'total_daily', daily: 2500 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ['retention']);
  assert.match(r.reason, /retention/);
});

test('非法情景参数抛 badRequest', () => {
  assert.throws(() => calc.runScenario(demoBaseline(), { type: 'global_factor', factor: -1 }), (e) => e.badRequest === true);
  assert.throws(() => calc.runScenario(demoBaseline(), { type: 'nope' }), (e) => e.badRequest === true);
});

test('单位经济：LTV 毛 ≈ ¥167；分成为空时取 0.30 并标默认值', () => {
  const u = calc.unitEconomics({ keep: 0.866, retention: 0.7753, arpu_new: 49.89, arpu_ren: 41.36, after_sale_rate: 0.2 });
  assert.equal(u.ok, true);
  assert.ok(Math.abs(u.ltv_gross - 166.79) < 0.05, `实际 ${u.ltv_gross}`);
  assert.ok(Math.abs(u.ltv_net - 166.79 * 0.8) < 0.05);
  assert.equal(u.share_source, 'default');
  assert.match(u.share_note, /默认值/);
  assert.ok(Math.abs(u.our_value - u.ltv_net * 0.3) < 0.02);
  assert.ok(Math.abs(u.channel_value - u.ltv_net * 0.7) < 0.02);
});

test('单位经济：配置了留成比例就用测量值；售后率缺失时净值为 null 而不是假装等于毛值', () => {
  const u = calc.unitEconomics({ keep: 0.866, retention: 0.7753, arpu_new: 49.89, arpu_ren: 41.36 }, { our_share_rate: 0.25 });
  assert.equal(u.share_source, 'cps_pay_channels');
  assert.equal(u.ltv_net, null);
  assert.equal(u.after_sale_source, 'missing');
  assert.equal(u.share_basis, 'gross');
});

test('baselineFromCohort 只取预测月，并带出参数来源', () => {
  const cohort = {
    model_version: 'cohort-v1.1', as_of: '2026-11-05',
    params: { keep: 0.866, retention: 0.7753, arpu_new: 49.89, arpu_ren: 41.36, source: 'calibrated', defaults_applied: [] },
    monthly: [
      { month: '2026-10', is_actual: true, total_gmv: 1 },
      { month: '2026-11', is_actual: false, is_partial: true, total_gmv: 7538289, new_sign_count: 38703, renewal_count: 171477, p25: 7303056, p75: 7773523 },
      { month: '2026-12', is_actual: false, total_gmv: 6816197, new_sign_count: 38703, renewal_count: 150000 },
    ],
  };
  const b = calc.baselineFromCohort(cohort);
  assert.equal(b.rows.length, 2);
  assert.equal(b.rows[0].days, 30);
  assert.equal(b.rows[1].days, 31);
  assert.deepEqual(b.missing, []);
  assert.equal(b.source.params_source, 'calibrated');
  assert.deepEqual(calc.baselineFromCohort({ insufficient_data: true, reason: 'x' }).missing, ['keep', 'retention', 'arpu_new', 'arpu_ren']);
});
