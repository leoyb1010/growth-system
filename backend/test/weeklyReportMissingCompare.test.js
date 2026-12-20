/**
 * 审计 R4 P1-10：缺失的 ASO/CPS 对照周期被强制转 0 → delta 变成「本周 − 0」的假增量。
 * 现在：无对照保留 null、delta 为 null（无对照不算增量）；有数据时口径不变。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../src/services/weeklyReportService');
const { _internal: I } = svc;

const ASO_EMPTY = { mode: 'range', summary: { optimized_keywords: 0, t3_keywords: 0, t1_keywords: 0, total_volume: 0, total_cost: 0 }, trend: [] };
const ASO_DATA = { mode: 'range', summary: { optimized_keywords: 10, t3_keywords: 4, t1_keywords: 2, total_volume: 500, total_cost: 20.5 }, trend: [{ date: '2026-12-08', t3_keywords: 4 }] };
const CPS_EMPTY = { period: { recorded_rows: 0, actual_amount: 0, actual_count: 0 }, trend: [] };
const CPS_DATA = { period: { recorded_rows: 3, actual_amount: 1000, actual_count: 5, effective_amount: 900, effective_count: 4, new_sign: 3, renewal: 2, new_refund: 0, renewal_refund: 0 }, trend: [{ date: '2026-12-08', amount: 1000 }] };

test('ASO：有本周无上周 → compare 与 delta 全为 null，不是 0', () => {
  assert.equal(I.hasAsoDashboardData(ASO_EMPTY), false);
  assert.equal(I.hasAsoDashboardData(ASO_DATA), true);
  const cur = I.normalizeAsoSummary(ASO_DATA);
  const cmp = I.normalizeAsoSummary(ASO_EMPTY);
  assert.equal(cur.optimized_keywords, 10);
  assert.equal(cmp.optimized_keywords, null, '缺失对照保留 null');
  assert.equal(cmp.total_cost, null);
  assert.equal(I.deltaValue(cur.t3_keywords, cmp.t3_keywords), null, '无对照不算增量');
  assert.equal(I.deltaRate(cur.t3_rate, cmp.t3_rate), null);
  // 有对照时口径不变
  assert.equal(I.deltaValue(cur.optimized_keywords, 4), 6);
  assert.equal(I.deltaValue(0, 0), 0);
});

test('CPS：有本周无上周 → compare 与 delta 全为 null', () => {
  assert.equal(I.hasCpsDashboardData(CPS_EMPTY), false);
  assert.equal(I.hasCpsDashboardData(CPS_DATA), true);
  const cur = I.normalizeCpsSummary(CPS_DATA);
  const cmp = I.normalizeCpsSummary(CPS_EMPTY);
  assert.equal(cur.actual_amount, 1000);
  assert.equal(cmp.actual_amount, null);
  assert.equal(cmp.actual_count, null);
  assert.equal(I.deltaValue(cur.actual_amount, cmp.actual_amount, 2), null);
  assert.equal(I.deltaValue(cur.actual_amount, 400, 2), 600);
});

test('CPS day_over_day：不可比（null delta）保留 null，不写成 0', () => {
  const dod = I.normalizeCpsDayOverDay({
    day_over_day: {
      current_date: '2026-12-12', compare_date: '2026-12-11',
      actual_amount: 500, actual_count: 2, refund_count: 0,
      actual_amount_delta: null, actual_amount_delta_pct: null,
      actual_count_delta: null, actual_count_delta_pct: null,
      refund_count_delta: null, refund_count_delta_pct: null,
    },
  });
  assert.equal(dod.actual_amount_delta, null);
  assert.equal(dod.actual_count_delta, null);
  assert.equal(dod.refund_count_delta, null);
  assert.equal(dod.actual_amount, 500);
  assert.equal(dod.refund_count, 0, '真实的 0 保持 0');
});

test('关键变化：无对照不写「较上周增加」', () => {
  const summary = { departments: [], total_gmv: { actual: 0, target: 0, rate: 0 } };
  const changes = I.buildKeyChanges(summary, [], [], {
    aso: { enabled: true, has_data: true, compare_available: false, delta: { t3_keywords: null, total_cost: null } },
    cps: { enabled: true, has_data: true, compare_available: false, delta: { actual_amount: null } },
  }).map((c) => c.text).join(' | ');
  assert.doesNotMatch(changes, /较上周/);
});
