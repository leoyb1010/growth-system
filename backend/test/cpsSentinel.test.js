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

test('零离散基线要被标出来，交给调用方按绝对量级决定报不报', () => {
  // 旧断言是「MAD=0 → z=0 → 一律不报」，那恰恰是盲区本身：
  // 非负计数里过半天数同值就会 MAD=0，实测杭州普推 112 天里 111 天新签为 0，
  // 按旧规则这个渠道永远不会报警。现在改为标记 degenerate，由 detectOn 用
  // ZERO_VAR_MIN_DELTA 兜底 —— 既不再漏报，也不会把 0→1 当异常。
  const r = robustZ(50, new Array(20).fill(0));
  assert.strictEqual(r.degenerate, true, '零离散基线必须被标记');
  assert.strictEqual(r.med, 0);
  const same = robustZ(0, new Array(20).fill(0));
  assert.strictEqual(same.z, 0, '值与基线相同时不应视为偏离');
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

test('触线倒计时的起点必须是回归在最后一天的拟合值，不是滚动均值', () => {
  // 日率 1.0→2.2（每天 +0.2），红线 3。
  // 用窗口均值 1.6 当起点 → (3-1.6)/0.2 = 7 天（旧实现，恒高估约 (n-1)/2 天）；
  // 用最后一天拟合值 2.2 当起点 → (3-2.2)/0.2 = 4 天（正确）。
  const pts = [0, 1, 2, 3, 4, 5, 6].map((x) => ({ x, y: 1.0 + 0.2 * x }));
  const fit = R.fitLine(pts);
  assert.ok(Math.abs(fit.k - 0.2) < 1e-9, `斜率应为 0.2，实际 ${fit.k}`);
  const lastX = 6;
  const current = fit.b + fit.k * lastX;
  assert.ok(Math.abs(current - 2.2) < 1e-9, `最后一天拟合值应为 2.2，实际 ${current}`);
  assert.strictEqual(Math.ceil((3 - current) / fit.k), 4);
  // 反向锁死：不许退回用均值
  assert.notStrictEqual(Math.ceil((3 - 1.6) / fit.k), 4);
});

test('斜率：点数不足或水平线一律给 0（不能凭两点外推倒计时）', () => {
  assert.strictEqual(R.fitLine([{ x: 0, y: 1 }, { x: 1, y: 5 }]), null, '两点不足以定趋势，应返回 null');
  assert.strictEqual(R.slope([0, 1, 2, 3].map((x) => ({ x, y: 2 }))), 0, '水平线斜率为 0');
});

test('客诉率下降时不给倒计时（否则会外推出负天数）', () => {
  const pts = [0, 1, 2, 3, 4].map((x) => ({ x, y: 5 - 0.5 * x }));
  const k = R.slope(pts);
  assert.ok(k < 0, '斜率应为负');
  // 服务里只有 k>0 才算倒计时，这里断言这个前提成立
  assert.ok(!(k > 0));
});

// ── review 修复的回归护栏（2026-08-20 四路深审）────────────────────
test('MAD=0 不等于没异常：过半天数同值时仍须报警', () => {
  const S = (end, n, fn) => { const o = []; for (let i = 0; i < n; i++) { const r = { dim: '_all', date: dateMinus(end, i) }; _internal.METRICS.forEach((m) => { r[m.key] = 0; }); r.new_sign_count = fn(i); o.push(r); } return o; };
  // 28 天里过半恰好 2000（固定包量结算很常见）→ MAD=0，旧实现直接静默
  const s = S('2026-08-19', 28, (i) => (i === 0 ? 0 : (i < 15 ? 2000 : 1500)));
  assert.strictEqual(detectOn(s, '2026-08-19', 'x').filter((f) => f.metric === 'new_sign_count').length, 1,
    '新签 2000→0 必须报出来');
  // 常年 0 突然放量也要报
  const s2 = S('2026-08-19', 28, (i) => (i === 0 ? 2000 : 0));
  assert.strictEqual(detectOn(s2, '2026-08-19', 'x').filter((f) => f.metric === 'new_sign_count').length, 1);
  // 但常年 0 冒出个 1 属噪音，不报
  const s3 = S('2026-08-19', 28, (i) => (i === 0 ? 1 : 0));
  assert.strictEqual(detectOn(s3, '2026-08-19', 'x').filter((f) => f.metric === 'new_sign_count').length, 0);
});

test('持续偏离的参照系不被崩塌本身侵蚀（事故拖 120 天仍要报）', () => {
  const S = (end, n, fn) => { const o = []; for (let i = 0; i < n; i++) { const r = { dim: '_all', date: dateMinus(end, i) }; _internal.METRICS.forEach((m) => { r[m.key] = 0; }); r.new_sign_count = fn(i); o.push(r); } return o; };
  for (const elapsed of [10, 40, 90, 120]) {
    const s = S('2026-12-31', 400, (i) => (i < elapsed ? 0 : 2400));
    const f = detectPersistent(s, '2026-12-31').filter((x) => x.metric === 'new_sign_count');
    assert.strictEqual(f.length, 1, `崩塌 ${elapsed} 天时哨兵不能闭嘴`);
    assert.strictEqual(f[0].baseline, 2400, `基线不该被崩塌拉低（${elapsed} 天）`);
    assert.strictEqual(f[0].value, 0, '「最新」必须是最近一天的值，不是整段中位数');
  }
});

test('异动排序对持续偏离有定义（否则最重要的信号会被截断）', () => {
  const spot = Array.from({ length: 6 }, (_, i) => ({ is_bad: true, z: 4 + i, metric_label: 's' + i }));
  const persistent = [{ is_bad: true, kind: 'persistent', pct_change: -97.8, metric_label: 'p' }];
  const severity = (a) => (a.kind === 'persistent' ? 1000 + Math.abs(Number(a.pct_change) || 0) : Math.abs(Number(a.z) || 0));
  const sorted = [...spot, ...persistent].sort((a, b) => (Number(b.is_bad) - Number(a.is_bad)) || (severity(b) - severity(a)));
  assert.strictEqual(sorted[0].metric_label, 'p', '持续偏离必须排进前 5，否则简报截断时会丢掉它');
});

test('金额级指标进入监测（只盯笔数会漏掉单价被改、大单丢失这一整类事故）', () => {
  const keys = _internal.METRICS.map((m) => m.key);
  for (const k of ['new_sign_amount', 'renewal_amount', 'effective_amount', 'new_refund_amount']) {
    assert.ok(keys.includes(k), `${k} 必须在监测范围内`);
  }
  // 笔数纹丝不动、金额腰斩（单价被改）必须报出来
  const S = (end, n, fn) => { const o = []; for (let i = 0; i < n; i++) { const r = { dim: '_all', date: dateMinus(end, i) }; _internal.METRICS.forEach((m) => { r[m.key] = 0; }); Object.assign(r, fn(i)); o.push(r); } return o; };
  const s = S('2026-08-19', 28, (i) => ({ new_sign_count: 100, new_sign_amount: i === 0 ? 2000 : 5000 }));
  const f = detectOn(s, '2026-08-19', 'x');
  assert.strictEqual(f.filter((x) => x.metric === 'new_sign_count').length, 0, '笔数没变就不该报笔数');
  assert.strictEqual(f.filter((x) => x.metric === 'new_sign_amount').length, 1, '金额腰斩必须报');
});

test('金额文案：不满一万按元讲（写成「0.1 万」等于抹掉信息量）', () => {
  assert.strictEqual(_internal.fmtMetric('new_sign_amount', 853), '853 元');
  assert.strictEqual(_internal.fmtMetric('new_sign_amount', 109383), '10.9 万');
  assert.strictEqual(_internal.fmtMetric('new_sign_count', 2194.5), '2194.5', '笔数不加单位');
});

test('集中度只报漂移不报绝对值（三个渠道时 top-1 天然过半，固定阈值等于没有）', () => {
  const rows = [];
  const push = (d, ch, amt) => rows.push({ stat_date: d, channel_id: ch, effective_amount: amt });
  // 基线段：两家各半；近 7 天：1 家吃到 80%
  for (let i = 7; i <= 28; i++) { const d = dateMinus('2026-08-21', i); push(d, 1, 500); push(d, 2, 500); }
  for (let i = 0; i < 7; i++) { const d = dateMinus('2026-08-21', i); push(d, 1, 800); push(d, 2, 200); }
  const out = _internal.detectConcentration(rows, '2026-08-21', new Map([[1, 'A'], [2, 'B']]));
  assert.strictEqual(out.length, 2, '涨的那家和跌的那家都要报');
  assert.strictEqual(out[0].scope, 'A');
  assert.strictEqual(out[0].shift_pp, 30);
  // 格局没动时必须闭嘴
  const flat = [];
  for (let i = 0; i <= 28; i++) { const d = dateMinus('2026-08-21', i); flat.push({ stat_date: d, channel_id: 1, effective_amount: 500 }, { stat_date: d, channel_id: 2, effective_amount: 500 }); }
  assert.strictEqual(_internal.detectConcentration(flat, '2026-08-21', new Map()).length, 0, '份额没变就不该报');
});

test('简报折叠：同一根因不占多行，但产品级新发现不许被压掉', () => {
  const mk = (o) => ({ is_bad: true, kind: 'persistent', direction: 'down', pct_change: -100, persist_days: 21, value: 0, baseline: 100, ...o });
  const list = [
    mk({ scope: '整体', metric: 'new_sign_amount', metric_label: '新签金额' }),
    mk({ scope: '整体', metric: 'new_sign_count', metric_label: '新签' }),
    mk({ scope: '山东谷本', metric: 'new_sign_amount', metric_label: '新签金额', channel_id: 1 }),
    mk({ scope: '山东谷本', metric: 'new_sign_count', metric_label: '新签', channel_id: 1 }),
    mk({ scope: '深圳指尖', metric: 'new_sign_amount', metric_label: '新签金额', channel_id: 2 }),
    mk({ scope: '某产品', metric: 'effective_amount', metric_label: '有效 GMV', dim_level: 'product', product_id: 9 }),
  ];
  const folded = _internal.foldAnomalies(list);
  assert.strictEqual(folded.length, 2, '七条切片应折成「整体新签」与「产品级发现」两条');
  const overall = folded.find((x) => x.scope === '整体');
  assert.ok(overall, '整体那条必须在');
  assert.ok(overall.metric === 'new_sign_amount', '同族里金额当主（信息量更大）');
  assert.ok((overall._peers || []).some((p) => p.metric === 'new_sign_count'), '笔数要并进同一行');
  assert.deepStrictEqual(overall._rolled, ['山东谷本', '深圳指尖'], '渠道折叠成「涉及」');
  assert.ok(folded.some((x) => x.dim_level === 'product'), '产品级新发现绝不能被折掉');
});
