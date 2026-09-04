/**
 * CPS 只读观察者金额脱敏（2026-09-04 S1）
 * ------------------------------------------------------------------
 * 旧正则只挡「以金额词结尾」的键（_amount$ / price$），cpsDashboardService 的
 * day_over_day / top_channels 带的 actual_amount_delta、actual_amount_delta_pct、
 * amount_delta、amount_delta_pct 全部漏网 —— delta ÷ pct 就能精确反推绝对收入。
 * 这里锁死：键名里任何位置出现金额词（含 _delta / _pct 派生键）一律剔除，计数类照常返回。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { __private } = require('../src/controllers/cpsController');
const { maskAmounts, AMOUNT_KEY_RE } = __private;

test('S1 派生金额键（_delta / _delta_pct）必须一并剔除，否则 delta ÷ pct 可反推绝对收入', () => {
  const out = maskAmounts({
    current_date: '2026-09-03',
    actual_count: 12, actual_count_delta: 2, actual_count_delta_pct: 0.2,
    actual_amount: 1000, actual_amount_delta: 100, actual_amount_delta_pct: 0.1,
    refund_count_delta_pct: 0.05,
    top_channels: [
      { channel_id: 3, count: 5, amount: 250, amount_delta: 50, amount_delta_pct: 0.25, unit_price: 49.9, paid_amount: 1 },
    ],
  });
  assert.deepEqual(out, {
    current_date: '2026-09-03',
    actual_count: 12, actual_count_delta: 2, actual_count_delta_pct: 0.2,
    refund_count_delta_pct: 0.05,
    top_channels: [{ channel_id: 3, count: 5 }],
  });
});

test('S1 键名任何位置出现 amount/price/revenue/income/gmv 都算金额键；计数与比率键不受影响', () => {
  for (const k of ['amount', 'Amount_Delta', 'amount_delta_pct', 'actual_amount_delta_pct', 'avg_price_per_order',
    'gmv_yoy', 'revenue_share', 'income_pct', 'unit_price', 'effective_amount', 'paid_amount']) {
    assert.ok(AMOUNT_KEY_RE.test(k), `${k} 应被脱敏`);
  }
  for (const k of ['count', 'actual_count_delta_pct', 'refund_rate', 'channel_id', 'stat_date', 'new_sign_count']) {
    assert.ok(!AMOUNT_KEY_RE.test(k), `${k} 不该被脱敏`);
  }
});

test('S1 脱敏是递归的：数组 / 嵌套对象里的金额键同样剔除，Date 与标量原样返回', () => {
  const d = new Date('2026-09-03T00:00:00Z');
  const out = maskAmounts({ at: d, list: [[{ amount: 1, n: 2 }]], deep: { deeper: { renewal_amount_delta: 9, ok: true } } });
  assert.equal(out.at, d);
  assert.deepEqual(out.list, [[{ n: 2 }]]);
  assert.deepEqual(out.deep, { deeper: { ok: true } });
  assert.equal(maskAmounts(null), null);
  assert.equal(maskAmounts(7), 7);
});
