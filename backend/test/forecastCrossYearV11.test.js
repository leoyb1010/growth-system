/**
 * v11 跨年先验（2026-10 H5）黄金用例：2027-01 上旬，上年 Q4 补录未完。
 *
 * v10：Q1 先验锚点直接取上年 Q4 原始实际（cqIdx > 0 才做季末补录外推），1 月上旬还没录 12 月最后几天时，
 *      Q1 先验系统性偏低；12/31 的「下季度」与 1/1 的「本季度」也因此断崖。
 * v11：上年 Q4 走与本年同一套季末补录外推；季末 10 天外 / 上年 Q4 已录到 12/31 → 原样用录入值。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { _internal } = require('../src/services/dashboardForecastService');
const { projectIndicator, projectPoint, composePoints, normalizeFactors } = _internal;
const { MODEL_VERSION } = require('../src/services/forecastSnapshotService');
const { getQuarterTimeProgress } = require('../src/utils/timeProgress');

function ctxAt(iso, extra = {}) {
  const now = new Date(iso);
  const m = now.getMonth();
  const cq = m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
  return {
    now, year: now.getFullYear(), cq, cqIdx: ['Q1', 'Q2', 'Q3', 'Q4'].indexOf(cq),
    qProgress: getQuarterTimeProgress(cq, now.getFullYear(), now) / 100,
    factors: normalizeFactors({}), ...extra,
  };
}
const H = (r, key) => r.horizons.find((h) => h.key === key);

// 2026 年只有 Q3/Q4（不足 3 季 → 不启用季节系数；Q3 一个完结季 → 0 个环比对 → 收缩环比 0）：
// 这样 12/31 与 1/1 两边的先验公式完全同构，切换跳变应为 0。
const Y2026 = {
  Q3: { target: 1800, actual: 2000 },
  Q4: { target: 2000, actual: 1700, as_of: '2026-12-24' },
};

test('v11 版本号', () => {
  assert.equal(MODEL_VERSION, 'v11');
});

test('H5 1 月上旬：上年 Q4 补录未完 → 按流速外推到季末，Q1 先验锚点用外推值（不是原始录入）', () => {
  const r = projectIndicator('GMV', '万元', { Q1: { target: 2100, actual: 0 } }, ctxAt('2027-01-06T18:30:00', { prevPerQ: Y2026 }));
  const bf = r.basis.backfill;
  assert.ok(bf, '应处于上年 Q4 的补录窗');
  assert.equal(bf.quarter, 'Q4');
  assert.equal(bf.year, 2026);
  assert.equal(bf.prev_year, true);
  assert.equal(bf.recorded, 1700);
  assert.ok(bf.projected > 1700, `补齐值应大于已录入 1700（实际 ${bf.projected}）`);
  assert.equal(r.basis.prior.anchor_quarter, 'Q4');
  assert.equal(r.basis.prior.anchor_value, bf.projected, '先验锚点 = 上年 Q4 补齐值');
  assert.equal(r.basis.quarter_state, 'pending_entry');
  assert.equal(H(r, 'current_quarter').p50, bf.projected, '零实际按先验持有（无环比、无季节系数时先验 = 锚点）');
  // 本年 Q4 只是未来季度，不能被标成「补录中」
  const q4 = r.quarter_projection.find((q) => q.quarter === 'Q4');
  assert.equal(q4.backfill_pending, undefined);
});

test('H5 跨年切换：12/31 的「下季度」与 1/1 的「本季度」同一个数（v10 这里断崖）', () => {
  const dec31 = projectIndicator('GMV', '万元', Y2026, ctxAt('2026-12-31T18:30:00'));
  const jan1 = projectIndicator('GMV', '万元', {}, ctxAt('2027-01-01T18:30:00', { prevPerQ: Y2026 }));
  const next = H(dec31, 'next_quarter').p50;
  const cur = H(jan1, 'current_quarter').p50;
  assert.ok(Math.abs(cur - next) / next < 0.001, `跨年跳变应≈0（${next} → ${cur}）`);
  assert.ok(Math.abs(jan1.basis.backfill.projected - H(dec31, 'current_quarter').p50) < 0.01, '上年 Q4 补齐值 = 12/31 的本季收官');
});

test('H5 补录窗外 / 已录到季末：用上年 Q4 录入值，不外推', () => {
  const late = projectIndicator('GMV', '万元', { Q1: { target: 2100, actual: 0 } }, ctxAt('2027-01-15T18:30:00', { prevPerQ: Y2026 }));
  assert.equal(late.basis.backfill, null, '上年 Q4 结束超过 10 天：录入值即最终');
  assert.equal(late.basis.prior.anchor_value, 1700);
  const done = projectIndicator('GMV', '万元', { Q1: { target: 2100, actual: 0 } }, ctxAt('2027-01-06T18:30:00', {
    prevPerQ: { ...Y2026, Q4: { target: 2000, actual: 1950, as_of: '2027-01-04' } },
  }));
  assert.equal(done.basis.backfill, null, '季末之后已有录入：视为补录完成');
  assert.equal(done.basis.prior.anchor_value, 1950);
});

test('H5 公司 GMV 合成：上年 Q4 补录合成 = 各部门补齐值之和；v10 的错展开一并修正', () => {
  const ctx = ctxAt('2027-01-06T18:30:00');
  const a = projectPoint('GMV', { Q1: { target: 1000, actual: 0 } }, { ...ctx, prevPerQ: Y2026 });
  const b = projectPoint('GMV', { Q1: { target: 500, actual: 0 } }, { ...ctx, prevPerQ: { Q3: { target: 400, actual: 500 }, Q4: { target: 500, actual: 600 } } });
  const base = projectPoint('GMV', { Q1: { target: 1500, actual: 0 } }, { ...ctx, prevPerQ: null });
  const c = composePoints(base, [a, b]);
  assert.equal(c.backfill.quarter, 'Q4');
  assert.equal(c.backfill.prev_year, true);
  assert.equal(c.backfill.recorded, 1700 + 600);
  assert.equal(c.backfill.projected, Math.round((a.backfill.projected + 600) * 100) / 100);
  assert.equal(c.backfill.name, undefined, '不能把整个部门点预测展开进 backfill');

  // 本年季末补录（10/3，Q3 补录中）：合成对象只含补录字段，quarter/projected 正确
  const oct = ctxAt('2026-10-03T18:30:00');
  const pa = projectPoint('GMV', { Q2: { target: 100, actual: 200 }, Q3: { target: 100, actual: 300, as_of: '2026-09-25' } }, oct);
  const pb = projectPoint('GMV', { Q2: { target: 100, actual: 100 }, Q3: { target: 100, actual: 150, as_of: '2026-09-28' } }, oct);
  const cb = composePoints(projectPoint('GMV', { Q3: { target: 200, actual: 450, as_of: '2026-09-28' } }, oct), [pa, pb]);
  assert.deepEqual(Object.keys(cb.backfill).sort(), ['as_of', 'observed_progress_pct', 'projected', 'quarter', 'recorded', 'window_days']);
  assert.equal(cb.backfill.quarter, 'Q3');
  assert.equal(cb.backfill.recorded, 450);
  assert.equal(cb.backfill.projected, Math.round((pa.backfill.projected + pb.backfill.projected) * 100) / 100);
});

// 跨年黄金哈希：数值变了必须同时 bump MODEL_VERSION 并在这里更新（同 forecastGolden.test.js 的规矩）
// 1/4、1/8：上年 Q4 1700（录到 12/24）补齐到 1837.76，Q1 先验 1729.66（季节系数 Q1/Q4）；1/12 窗外按 1700 → 1600。
const GOLDEN = { model_version: 'v11', hash: 'b08217a97fdf3148422e611201c8db02cc074398c3be75845c93798343b8b645' };
test('H5 跨年黄金哈希', () => {
  const cases = [
    ['2027-01-04T09:30:00', { Q1: { target: 2100, actual: 30, as_of: '2027-01-03' } }],
    ['2027-01-08T09:30:00', { Q1: { target: 2100, actual: 260, as_of: '2027-01-07' } }],
    ['2027-01-12T09:30:00', { Q1: { target: 2100, actual: 0 } }],
  ];
  const out = cases.map(([at, perQ]) => {
    const r = projectIndicator('GMV', '万元', perQ, ctxAt(at, { prevPerQ: { Q1: { target: 1500, actual: 1600 }, Q2: { target: 1600, actual: 1700 }, ...Y2026 } }));
    return [at, r.horizons.map((h) => [h.key, h.p25, h.p50, h.p75]), r.basis.backfill, r.basis.prior];
  });
  const hash = crypto.createHash('sha256').update(JSON.stringify(out)).digest('hex');
  assert.equal(MODEL_VERSION, GOLDEN.model_version);
  assert.equal(hash, GOLDEN.hash, `跨年预测输出变了：确认后把 GOLDEN.hash 更新为 ${hash}。当前输出：${JSON.stringify(out)}`);
});
