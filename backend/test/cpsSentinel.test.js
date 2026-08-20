/**
 * 连包投流哨兵 · 算法回归
 * 全部用构造数据，不连库 —— 保证 CI 可跑、不依赖生产数据形态。
 */
const test = require('node:test');
const assert = require('node:assert');
const { _internal } = require('../src/services/cpsSentinelService');
const { robustZ, median, detectOn, detectPersistent, attribute, dateMinus, PERSIST_MIN_DAYS } = _internal;

/** 造一段日序列：从 endDate 往前 n 天，值由 fn(i) 给出（i=0 是 endDate） */
function series(endDate, n, fn) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = dateMinus(endDate, i);
    const v = fn(i);
    out.push({
      dim: '_all', date: d,
      new_sign_count: v, renewal_count: 0, new_refund_count: 0,
      renewal_refund_count: 0, after_sale_refund_count: 0,
      new_terminate_count: 0, complaint_count: 0,
    });
  }
  return out;
}

test('中位数与 MAD：极值不该把基线带偏（连包日数据尖峰厚尾）', () => {
  const base = [100, 100, 100, 100, 100, 100, 100, 100, 100, 9999];
  const { med } = robustZ(100, base);
  assert.strictEqual(med, 100, '一个 9999 的尖峰不该改变中位数');
  assert.strictEqual(median([1, 2, 3, 4]), 2.5);
});

test('基线完全不动时不判异常（否则"第一次有数"会被误报）', () => {
  const { z } = robustZ(50, new Array(20).fill(0));
  assert.strictEqual(z, 0, 'MAD=0 必须返回 0，不能返回 Infinity');
});

test('突发暴跌能被抓到，且方向判为「坏」', () => {
  // 前 28 天稳定在 2000 上下，今天掉到 100
  const s = series('2026-08-03', 30, (i) => (i === 0 ? 100 : 2000 + (i % 3) * 50));
  const found = detectOn(s, '2026-08-03', '整体');
  const sign = found.find((f) => f.metric === 'new_sign_count');
  assert.ok(sign, '新签暴跌必须被检出');
  assert.strictEqual(sign.direction, 'down');
  assert.strictEqual(sign.is_bad, true, '新签下跌是坏消息');
  assert.ok(sign.pct_change < -90, `跌幅应超过 90%，实际 ${sign.pct_change}`);
});

test('日常波动不报（±15% 抖动不该触发）', () => {
  const s = series('2026-08-03', 30, (i) => 2000 + ((i * 137) % 300) - 150);
  const found = detectOn(s, '2026-08-03', '整体');
  assert.strictEqual(found.length, 0, `日常波动不该报异常，实际报了 ${found.length} 条`);
});

test('缓慢崩塌：28 日基线会失灵，持续偏离必须补上（真实事故形态）', () => {
  // 复刻 2026-08 实况：从 2400/日 用 19 天单调衰减到 0
  const decay = (i) => {
    if (i >= 19) return 2400;              // 19 天前是正常水平
    return Math.max(0, Math.round(2400 * (i / 19) ** 2));
  };
  const s = series('2026-08-19', 95, decay);

  // 28 日基线此时已被崩塌本身拉低 → 突发检测失灵，这正是要证明的盲区
  const spot = detectOn(s, '2026-08-19', '整体').filter((f) => f.metric === 'new_sign_count');
  assert.strictEqual(spot.length, 0, '崩塌已成"新常态"，突发检测确实测不出来');

  // 持续偏离必须报出来，且天数接近真实持续时长
  const persist = detectPersistent(s, '2026-08-19').filter((f) => f.metric === 'new_sign_count');
  assert.strictEqual(persist.length, 1, '持续偏离必须补上这个盲区');
  assert.ok(persist[0].persist_days >= PERSIST_MIN_DAYS, '持续天数应达到门槛');
  assert.strictEqual(persist[0].is_bad, true);
});

test('缺数据的日子不中断持续计数（全员停报时哨兵不能闭嘴）', () => {
  const s = series('2026-08-19', 95, (i) => (i < 20 ? 10 : 2000))
    .filter((r) => r.date !== '2026-08-17');   // 挖掉中间一天
  const persist = detectPersistent(s, '2026-08-19').filter((f) => f.metric === 'new_sign_count');
  assert.strictEqual(persist.length, 1, '中间缺一天不该让持续偏离漏报');
  assert.ok(persist[0].persist_days >= 10, `缺失日应被跳过而非中断，实际 ${persist[0].persist_days} 天`);
});

test('归因：贡献拆解按同向排序且份额加总 100%', () => {
  const today = [
    { channel_id: 1, product_id: 10, new_sign_count: 10 },
    { channel_id: 2, product_id: 10, new_sign_count: 50 },
  ];
  const base = [];
  for (let i = 1; i <= 10; i++) {
    base.push({ stat_date: `2026-07-${String(i).padStart(2, '0')}`, channel_id: 1, product_id: 10, new_sign_count: 1000 });
    base.push({ stat_date: `2026-07-${String(i).padStart(2, '0')}`, channel_id: 2, product_id: 10, new_sign_count: 200 });
  }
  const names = new Map([[1, '甲渠道'], [2, '乙渠道']]);
  const attr = attribute(today, base, 'new_sign_count', 'channel_id', names);
  assert.strictEqual(attr[0].name, '甲渠道', '降幅最大的应排第一');
  assert.ok(attr[0].share_pct > attr[1].share_pct);
  assert.strictEqual(attr.reduce((s, a) => s + a.share_pct, 0), 100);
});

test('归因只保留同向贡献者（反向的是抵消项，列出来会误导）', () => {
  const today = [
    { channel_id: 1, new_sign_count: 10 },     // 大降
    { channel_id: 2, new_sign_count: 900 },    // 略涨
  ];
  const base = [];
  for (let i = 1; i <= 10; i++) {
    base.push({ stat_date: `2026-07-0${i % 10}`, channel_id: 1, new_sign_count: 1000 });
    base.push({ stat_date: `2026-07-0${i % 10}`, channel_id: 2, new_sign_count: 800 });
  }
  const attr = attribute(today, base, 'new_sign_count', 'channel_id', new Map([[1, '甲'], [2, '乙']]));
  assert.ok(attr.every((a) => a.delta < 0), '总体是降，不该把上涨的渠道列为主因');
});

test('样本不足不判定（新渠道刚上线不该被报异常）', () => {
  const s = series('2026-08-03', 5, (i) => (i === 0 ? 5 : 2000));
  assert.strictEqual(detectOn(s, '2026-08-03', '整体').length, 0);
});

// ── 客诉红线（2026-08 客诉改手工台账后新增）────────────────────────
const redline = require('../src/services/cpsRedlineService');
const R = redline._internal;

test('触线倒计时：线性外推的天数要与手算一致', () => {
  // 每天涨 0.2‱，当前 1.6‱，红线 3‱ → (3-1.6)/0.2 = 7 天
  const pts = [0, 1, 2, 3, 4, 5, 6].map((x) => ({ x, y: 1.0 + 0.2 * x }));
  const k = R.slope(pts);
  assert.ok(Math.abs(k - 0.2) < 1e-9, `斜率应为 0.2，实际 ${k}`);
  assert.strictEqual(Math.ceil((3 - 1.6) / k), 7);
});

test('斜率：点数不足或水平线一律给 0（不能凭两点外推倒计时）', () => {
  assert.strictEqual(R.slope([{ x: 0, y: 1 }, { x: 1, y: 5 }]), 0, '两点不足以定趋势');
  assert.strictEqual(R.slope([0, 1, 2, 3].map((x) => ({ x, y: 2 }))), 0, '水平线斜率为 0');
});

test('客诉率下降时不给倒计时（否则会外推出负天数）', () => {
  const pts = [0, 1, 2, 3, 4].map((x) => ({ x, y: 5 - 0.5 * x }));
  const k = R.slope(pts);
  assert.ok(k < 0, '斜率应为负');
  // 服务里只有 k>0 才算倒计时，这里断言这个前提成立
  assert.ok(!(k > 0));
});
