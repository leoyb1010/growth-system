/**
 * CPS 续费留存模型测试
 * ------------------------------------------------------------------
 * 修正前：续费被当作恒定地板（衰减系数写死 1.0），于是「新签停止」对全年预测只有 -0.2%，
 * 与业务直觉严重不符。真实机制是续费来自存量池，新签停止 → 池不再补水 → 逐月萎缩。
 * 锁死：
 *  1. 留存率必须把「售后退款」计入流失（旧 refund_rate 漏掉它，低估近 8 倍）；
 *  2. 数据不足时返回 null，绝不用默认值冒充测量值；
 *  3. 留存率有上下界，不允许 >1（池子不会自己变大）。
 */
const test = require('node:test');
const assert = require('node:assert');
const { _internal } = require('../src/services/cpsRetentionModel');
const { retentionFromRefunds, RETENTION_FLOOR, RETENTION_CEIL } = _internal;

test('留存率必须计入售后退款（漏掉它会把流失低估近 8 倍）', () => {
  const rows = [{ renewal_count: 1000, renewal_refund_count: 30, after_sale_refund_count: 200 }];
  const r = retentionFromRefunds(rows);
  // 含售后：流失 230/1000 = 23% → 留存 77%
  assert.ok(Math.abs(r - 0.77) < 0.01, `应为 0.77 左右，实际 ${r}`);
  // 若只算续费退款会得到 0.97，那是错的
  assert.ok(r < 0.9, '不得只按续费退款算出 0.97 这种虚高留存');
});

test('无续费数据时返回 null，不编造', () => {
  assert.strictEqual(retentionFromRefunds([{ renewal_count: 0, renewal_refund_count: 0, after_sale_refund_count: 0 }]), null);
  assert.strictEqual(retentionFromRefunds([]), null);
});

test('留存率被夹在合理区间内，不允许大于 1', () => {
  const weird = retentionFromRefunds([{ renewal_count: 100, renewal_refund_count: -50, after_sale_refund_count: 0 }]);
  assert.ok(weird <= RETENTION_CEIL, '留存率不得 >1（池子不会自己变大）');
  const heavy = retentionFromRefunds([{ renewal_count: 100, renewal_refund_count: 90, after_sale_refund_count: 90 }]);
  assert.ok(heavy >= RETENTION_FLOOR, '异常数据不得把留存压到不合理的低值');
});

test('续费衰减公式：新签维持时收敛到稳态，新签停止时一路萎缩', () => {
  const ret = 0.71, k = 90;             // 3 个月后
  const dailyRet = Math.pow(ret, 1 / 30);
  const decay = (inflowRatio) => inflowRatio + (1 - inflowRatio) * Math.pow(dailyRet, k);
  const stopped = decay(0);             // 无补水
  const sustained = decay(1);           // 补水刚好维持
  assert.ok(stopped < 0.5, `新签停止 3 个月后续费应显著萎缩，实际保留 ${stopped.toFixed(2)}`);
  assert.strictEqual(sustained, 1, '补水充足时续费不应衰减');
  assert.ok(stopped < sustained, '两种情景必须分叉——这正是修正前缺失的传导路径');
});
