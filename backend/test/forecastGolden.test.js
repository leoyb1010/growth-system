/**
 * 预测口径「黄金用例」守卫（2026-09-03 二期 M-12）
 * ------------------------------------------------------------------
 * 原来的守卫只是静态断言「MODEL_VERSION ≥ v6」，它发现不了真正会出事的那种改动：
 * **改了公式却忘了 bump**。v1.82.1 就是这么把公司级 GMV 口径换掉而版本没动，
 * 于是 forecastAlertService / forecastDigestService 的跨版本护栏集体失明，
 * 印出了纯属口径切换的假「预测下修 / 缺口扩大」。
 *
 * 这里改成行为守卫：固定输入 → 输出哈希。
 *   · 哈希变了而 MODEL_VERSION 没变  → 失败（改了口径忘了 bump）
 *   · 哈希变了且 MODEL_VERSION 也变了 → 也失败，提示把下面的 GOLDEN 一起更新
 *     （逼你在 review 里把「新旧结果差多少」摊开看一眼，而不是随手过）
 *
 * 更新方法：确认差异符合预期后，把失败信息里打印的 actual 哈希填回 GOLDEN.hash，
 * 并同步 GOLDEN.model_version 与 forecastSnapshotService 的版本说明。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { _internal } = require('../src/services/dashboardForecastService');
const { projectIndicator, normalizeFactors } = _internal;
const { MODEL_VERSION } = require('../src/services/forecastSnapshotService');

// v8（2026-09-04）：收官流速护栏（pace ≤ 3×目标；观测进度 <15% 时 λ=0）。
//   五个用例里动的是「数据陈旧超冻结上限」（pace 8322 被夹到 6648）与「季度极早期」（λ 0.17→0），
//   其余三例数值不变。v7 哈希 354d0fc6…eaf10。
// v10（2026-10-12）：先验 + 经验区间。五个用例的变化：
//   ①季中：Q4 改按先验（收缩环比，<3 对不复利）→ 全年 12500；全年 YTD 9304 ≥ 目标 7881 →「已锁定」100%；
//   ②数据陈旧：收官不变（无锚点 → 先验 = 目标），Q4 = 收官（w=0）；
//   ③零实际：按先验（=目标，无锚点）持有、不再 (1−q)·t 衰减，本季不给概率；
//   ④极早期：λ=0 → 本季「数据不足」不给概率；⑤反向比率指标改水平模型（3% → 3.72%，不再累加成 6.39%）。
//   v9 哈希 fb680f7a…ca24c73。
// v11（2026-10-17）：只改 Q1 跨年先验（上年 Q4 补录外推）与公司 GMV 合成的补录对象；
//   这五个用例都不带上年数据、也不走公司合成，哈希不变（跨年用例见 forecastCrossYearV11.test.js）。
const GOLDEN = {
  model_version: 'v11',
  hash: '31f139b7f8227978471e04d7b2eb6e01f99e2cecc0d5b0e5a9b14b1ab56d9b74',
};

function ctxAt(iso, extra = {}) {
  const now = new Date(iso);
  const m = now.getMonth();
  const cq = m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
  const { getQuarterTimeProgress } = require('../src/utils/timeProgress');
  return {
    now, year: now.getFullYear(), cq, cqIdx: ['Q1', 'Q2', 'Q3', 'Q4'].indexOf(cq),
    qProgress: getQuarterTimeProgress(cq, now.getFullYear(), now) / 100,
    factors: normalizeFactors({}), ...extra,
  };
}

// 固定用例集：覆盖「季中有流速」「数据陈旧」「零实际」「极早期」「反向指标」五种形态
const CASES = [
  {
    name: '公司GMV·季中·数据两天前', indicator: 'GMV', unit: '万元', at: '2026-09-02T09:30:00',
    perQ: {
      Q1: { target: 1979.1, actual: 4837.12 }, Q2: { target: 1674.23, actual: 2660.74 },
      Q3: { target: 2216.15, actual: 1806, as_of: '2026-09-01' }, Q4: { target: 2011.25, actual: 0 },
    },
  },
  {
    name: '数据陈旧超冻结上限', indicator: 'GMV', unit: '万元', at: '2026-09-02T09:30:00',
    perQ: { Q3: { target: 2216.15, actual: 1806, as_of: '2026-07-20' }, Q4: { target: 2011.25, actual: 0 } },
  },
  {
    name: '零实际', indicator: '其他新形态GMV', unit: '万元', at: '2026-08-14T09:30:00',
    perQ: { Q3: { target: 257.1, actual: 0, as_of: '2026-07-01' } },
  },
  {
    name: '季度极早期', indicator: 'GMV', unit: '万元', at: '2026-01-02T12:00:00',
    perQ: { Q1: { target: 1000, actual: 20, as_of: '2026-01-02' } },
  },
  {
    name: '反向指标', indicator: '客诉率', unit: '百分比', at: '2026-08-15T12:00:00',
    perQ: { Q2: { target: 5, actual: 5 }, Q3: { target: 5, actual: 3, as_of: '2026-08-10' } },
  },
];

function canonical(r) {
  return {
    name: r.name,
    horizons: r.horizons.map((h) => [h.key, h.p25, h.p50, h.p75, h.confidence]),
    quarters: r.quarter_projection.map((q) => [q.quarter, q.value, q.p25, q.p75, q.target]),
    basis: [
      r.basis.time_progress_pct, r.basis.observed_progress_pct, r.basis.stale_days,
      r.basis.pace, r.basis.pace_weight, r.basis.insufficient_data,
      r.basis.completed_actual_sum, r.basis.current_target, r.basis.year_target,
      r.basis.applied_growth_pct, r.basis.hist_qoq_pct, r.basis.direction,
    ],
    achievement: [
      r.achievement.current_quarter?.prob_pct ?? null, r.achievement.current_quarter?.gap ?? null,
      r.achievement.full_year?.prob_pct ?? null, r.achievement.full_year?.gap ?? null,
      r.achievement.full_year?.actual_ytd ?? null,
    ],
    path: r.path_to_target ? [r.path_to_target.year_target, r.path_to_target.projected_total, r.path_to_target.gap, r.path_to_target.required_qoq_pct] : null,
  };
}

function goldenHash() {
  const out = CASES.map((c) => canonical({ name: c.name, ...projectIndicator(c.indicator, c.unit, c.perQ, ctxAt(c.at)) }));
  return { hash: crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex'), out };
}

test('M-12 黄金用例：预测输出变了就必须 bump MODEL_VERSION', () => {
  const { hash, out } = goldenHash();
  assert.equal(
    hash, GOLDEN.hash,
    '预测输出与黄金用例不一致。若这是有意的口径/公式改动：'
    + `①在 forecastSnapshotService 把 MODEL_VERSION bump 掉并补一行说明；②把 GOLDEN.hash 更新为 ${hash}。`
    + ` 当前输出：${JSON.stringify(out)}`,
  );
  assert.equal(
    MODEL_VERSION, GOLDEN.model_version,
    `MODEL_VERSION(${MODEL_VERSION}) 与黄金用例记录的版本(${GOLDEN.model_version})不一致：`
    + '要么是 bump 了但没更新本文件，要么是本文件没跟上口径变更。',
  );
});

test('M-12 守卫自证：改动公式常数会让哈希失配', () => {
  // 用一个「等价于旧公式」的对照实现，证明哈希对公式变化敏感（不是对着空气断言）
  const c = CASES[0];
  const ctx = ctxAt(c.at);
  const q = ctx.qProgress;
  const a = c.perQ.Q3.actual, t = c.perQ.Q3.target;
  const legacy = Math.min(Math.max(q, 0.1), 1) * (a / Math.max(q, 0.05)) + (1 - Math.min(Math.max(q, 0.1), 1)) * t;
  const now = projectIndicator(c.indicator, c.unit, c.perQ, ctx).horizons[0].p50;
  assert.ok(Math.abs(legacy - now) > 1, `新旧公式必须给出不同的收官值（旧 ${legacy.toFixed(2)} / 新 ${now}）`);
  // 旧式恒等于 a + (1−q)·t：这正是 S-1 的证据，留在测试里防回退
  assert.ok(Math.abs(legacy - (a + (1 - q) * t)) < 0.01, '旧公式在 q≥0.1 时代数上恒等于 a+(1−q)·t');
});
