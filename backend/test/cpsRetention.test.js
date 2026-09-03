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
const { retentionFromRefunds, RETENTION_FLOOR, RETENTION_CEIL, MIN_RENEWAL_SAMPLE } = _internal;

test('留存率必须计入售后退款（漏掉它会把流失低估近 8 倍）', () => {
  // 纯续费切片（当期没有新签）：售后退款全部归属续费，与旧口径一致
  const rows = [{ renewal_count: 1000, new_sign_count: 0, renewal_refund_count: 30, after_sale_refund_count: 200 }];
  const r = retentionFromRefunds(rows);
  // 含售后：流失 230/1000 = 23% → 留存 77%
  assert.ok(Math.abs(r - 0.77) < 0.01, `应为 0.77 左右，实际 ${r}`);
  // 若只算续费退款会得到 0.97，那是错的
  assert.ok(r < 0.9, '不得只按续费退款算出 0.97 这种虚高留存');
});

/**
 * 2026-09-03 审计修正：这条断言原来固化的是**有偏的旧口径**。
 *
 * 旧实现把 after_sale_refund 整笔除以 renewal_count，而售后退款同时来自新签与续费
 * （cpsCalcService：actual_count = 新签 + 续费 − 售后退款，分母就是两者之和）。
 * 后果是新签越多的月份留存被压得越低，而 2026 年 8 月新签归零后这份污染消失，
 * 留存反而"自动变好" 0.69 → 0.75 —— 一个会因为生意变差而变好的指标。
 * 修正后按窗口内「新签单 : 续费单」占比分摊，生产 5–8 月得到
 * 0.778 / 0.769 / 0.756 / 0.759，跨新签塌方保持稳定。
 *
 * 所以这里把断言换成「同样的退款数，新签越多留存越高」这条**不变量**，
 * 而不是把某个具体数值再钉一次。
 */
test('售后退款按新签/续费占比分摊，不再整笔挂在续费头上', () => {
  const base = { renewal_count: 1000, renewal_refund_count: 30, after_sale_refund_count: 200 };
  const noNewSign = retentionFromRefunds([{ ...base, new_sign_count: 0 }]);
  const halfNewSign = retentionFromRefunds([{ ...base, new_sign_count: 1000 }]);
  // 新签 1000 : 续费 1000 → 售后退款只有一半算作续费流失 → 流失 130/1000 → 留存 0.87
  assert.ok(Math.abs(halfNewSign - 0.87) < 0.01, `新签占一半时应为 0.87 左右，实际 ${halfNewSign}`);
  assert.ok(halfNewSign > noNewSign, '同样的退款数下，新签越多归属续费的售后退款越少，留存必须更高');
  // 旧口径（整笔挂续费）恒为 0.77，与新签量无关 —— 这正是被修掉的偏差
  assert.ok(Math.abs(halfNewSign - 0.77) > 0.05, '不得再退回"与新签量无关"的旧口径');
});

test('无续费数据时返回 null，不编造', () => {
  assert.strictEqual(retentionFromRefunds([{ renewal_count: 0, renewal_refund_count: 0, after_sale_refund_count: 0 }]), null);
  assert.strictEqual(retentionFromRefunds([]), null);
});

test('样本不足（产品级切片）返回 null，而不是夹到 0.5 冒充测量值', () => {
  // 旧行为：续费 100 单、退款 180 单 → churn 1.8 → 被 clamp 成 0.5 返回，
  // 再被当成"实测留存"喂进预测。样本不足就该说不知道。
  const tiny = retentionFromRefunds([{ renewal_count: MIN_RENEWAL_SAMPLE - 1, new_sign_count: 0, renewal_refund_count: 10, after_sale_refund_count: 10 }]);
  assert.strictEqual(tiny, null, `续费样本 < ${MIN_RENEWAL_SAMPLE} 必须返回 null`);
});

test('留存率有上界无假下界：>1 收到 1，低于合理下界返回 null', () => {
  const weird = retentionFromRefunds([{ renewal_count: 2000, new_sign_count: 0, renewal_refund_count: -500, after_sale_refund_count: 0 }]);
  assert.ok(weird <= RETENTION_CEIL, '留存率不得 >1（池子不会自己变大）');
  // 流失 90% 属于口径异常：旧实现夹成 0.5 返回，等于把"我不知道"包装成"我测到 50%"
  const heavy = retentionFromRefunds([{ renewal_count: 2000, new_sign_count: 0, renewal_refund_count: 1800, after_sale_refund_count: 0 }]);
  assert.strictEqual(heavy, null, `低于合理下界 ${RETENTION_FLOOR} 必须返回 null，不得夹到边界`);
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
