/**
 * 经营预测二期修复的纯函数层测试（2026-09-03）
 *  S-1 本季收官：实际流速真正参与（不再被代数消掉）
 *  S-2 不录入日不再线性衰减（锯齿消失）+ 长期不录仍会解冻
 *  S-3 零实际不再预测成"刚好达标"
 *  S-4 数据修订与业务变化分开
 *  M-3 回测：可比版本世代 / horizon 分桶 / 跨年 / 下季视界取值
 *  M-4 区间双向校准
 *  M-7 录入后重拍快照的开关语义
 *  M-11 单位一致性
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { _internal } = require('../src/services/dashboardForecastService');
const { projectIndicator, normalizeFactors, aggregateRows, dominantUnitOf, capConf, quarterProgressAt } = _internal;
const { _internal: alertInternal } = require('../src/services/forecastAlertService');
const { detectDataRevision, computeMetric } = alertInternal;
const snapshotService = require('../src/services/forecastSnapshotService');
const accInternal = require('../src/services/forecastAccuracyService')._internal;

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
const closeQOf = (r) => r.horizons.find((h) => h.key === 'current_quarter').p50;

/* ── S-1 ─────────────────────────────────────────────────────────── */

test('S-1 领先者不再被压低：实际流速进入收官值', () => {
  // 生产口径：运营组 Q3 GMV 实际 700 / 目标 240（达成 292%），9/2 时间进度 68.91%
  const ctx = ctxAt('2026-09-02T09:30:00');
  const perQ = { Q3: { target: 240, actual: 700, as_of: '2026-09-01' } };
  const r = projectIndicator('GMV', '万元', perQ, ctx);
  const closeQ = closeQOf(r);
  const legacy = 700 + (1 - ctx.qProgress) * 240;          // 旧式恒等式
  const purePace = 700 / ctx.qProgress;                    // 纯流速
  assert.ok(closeQ > legacy + 100, `领先者不该被压回目标节奏（旧 ${legacy.toFixed(1)} / 新 ${closeQ}）`);
  assert.ok(closeQ < purePace * 1.05, `也不该超过纯流速太多（纯流速 ${purePace.toFixed(1)} / 新 ${closeQ}）`);
  assert.ok(r.basis.pace > 0 && r.basis.pace_weight > 0.5, '季末应偏流速');
});

test('S-1 落后者不再被自动追平到目标', () => {
  const ctx = ctxAt('2026-09-02T09:30:00');
  // 达成 50%：实际 500 / 目标 1000，进度 68.91%
  const r = projectIndicator('GMV', '万元', { Q3: { target: 1000, actual: 500, as_of: '2026-09-01' } }, ctx);
  const closeQ = closeQOf(r);
  const legacy = 500 + (1 - ctx.qProgress) * 1000;
  assert.ok(closeQ < legacy, `落后者不该被剩余时间按目标节奏抬平（旧 ${legacy.toFixed(1)} / 新 ${closeQ}）`);
  assert.ok(closeQ / 1000 < 0.85, `按 50% 的流速跑，收官不该接近达标（实际 ${(closeQ / 10).toFixed(1)}%）`);
});

test('S-1 旧公式的恒等式已不再成立（防回退）', () => {
  const ctx = ctxAt('2026-09-02T09:30:00');
  const r = projectIndicator('GMV', '万元', { Q3: { target: 2216.15, actual: 1806, as_of: '2026-09-01' } }, ctx);
  const legacy = 1806 + (1 - ctx.qProgress) * 2216.15;
  assert.ok(Math.abs(closeQOf(r) - legacy) > 50, `新收官必须与 a+(1−q)·t 明显不同（差 ${(closeQOf(r) - legacy).toFixed(2)}）`);
});

/* ── S-2 ─────────────────────────────────────────────────────────── */

test('S-2 不录入的日子收官值不再逐日衰减（锯齿消失）', () => {
  const perQ = { Q3: { target: 2216.15, actual: 1806, as_of: '2026-09-01' } };
  const days = ['2026-09-01T18:30:00', '2026-09-02T18:30:00', '2026-09-03T18:30:00', '2026-09-04T18:30:00'];
  const vals = days.map((d) => closeQOf(projectIndicator('GMV', '万元', perQ, ctxAt(d))));
  const spread = Math.max(...vals) - Math.min(...vals);
  assert.ok(spread < 0.01, `观测点未变时收官值应恒定（实测极差 ${spread.toFixed(4)}，各日 ${vals.join(' / ')}）`);
  // 对照：旧公式同期每天掉 t/92 ≈ 24.09
  const legacy = days.map((d) => { const c = ctxAt(d); return 1806 + (1 - c.qProgress) * 2216.15; });
  assert.ok(legacy[0] - legacy[3] > 60, `旧公式三天要掉 ${(legacy[0] - legacy[3]).toFixed(1)}（就是那条锯齿）`);
});

test('S-2 收官值只随新数据变化，且跟着新数据的方向走', () => {
  const at = ctxAt('2026-09-01T18:30:00');
  const before = closeQOf(projectIndicator('GMV', '万元', { Q3: { target: 2216.15, actual: 1734, as_of: '2026-08-29' } }, at));
  // 8/29 → 9/1 三天里，原流速折算约 28.9/日
  const slower = closeQOf(projectIndicator('GMV', '万元', { Q3: { target: 2216.15, actual: 1734 + 3 * 15, as_of: '2026-09-01' } }, at));
  const faster = closeQOf(projectIndicator('GMV', '万元', { Q3: { target: 2216.15, actual: 1734 + 3 * 45, as_of: '2026-09-01' } }, at));
  assert.ok(faster > before, `新增量高于原流速 → 收官上移（${before.toFixed(1)} → ${faster.toFixed(1)}）`);
  assert.ok(slower < before, `新增量低于原流速 → 收官下移（${before.toFixed(1)} → ${slower.toFixed(1)}）`);
  // 这才是「预测下修」该有的成因：新录的数确实慢了，而不是日历又翻了一页
  assert.ok(faster - slower > 50, '两种录入的差异必须体现在收官值上');
});

test('S-2 长期不录会解冻：超过冻结上限后不再假装照旧在跑', () => {
  const fresh = projectIndicator('GMV', '万元', { Q3: { target: 2216.15, actual: 1806, as_of: '2026-09-01' } }, ctxAt('2026-09-02T18:30:00'));
  const stale = projectIndicator('GMV', '万元', { Q3: { target: 2216.15, actual: 1806, as_of: '2026-07-25' } }, ctxAt('2026-09-02T18:30:00'));
  assert.ok(stale.basis.stale_days > 30, `陈旧天数应被报出（实际 ${stale.basis.stale_days}）`);
  assert.equal(stale.horizons[0].confidence, 'low', '数据陈旧 → 本季置信降到 low');
  assert.ok(stale.basis.observed_progress_pct < fresh.basis.observed_progress_pct, '陈旧数据的观测进度被冻结上限限制');
  const u = (h) => (h.p75 - h.p50) / h.p50;
  assert.ok(u(stale.horizons[0]) > u(fresh.horizons[0]), '外推期越长区间越宽');
});

test('S-2 已完结季度收官恒等于实际（查历史年份时不得再"预测"一遍已发生的事）', () => {
  const now = new Date(2024, 11, 31, 23, 59, 59);   // 历史年份视图的锚点
  const r = projectIndicator('GMV', '万元', {
    Q3: { target: 100, actual: 120 }, Q4: { target: 100, actual: 90, as_of: '2024-12-05' },
  }, {
    now, year: 2024, cq: 'Q4', cqIdx: 3,
    qProgress: getQuarterTimeProgress('Q4', 2024, now) / 100, factors: normalizeFactors({}),
  });
  assert.equal(closeQOf(r), 90, '季度已结束 → 收官 = 实际，观测窗按整季');
  assert.equal(r.basis.observed_progress_pct, 100);
  assert.equal(r.basis.stale_days, null, '已完结季度不谈"数据陈旧"');
});

/* ── S-3 ─────────────────────────────────────────────────────────── */

// v10（2026-10）：零实际不再逐日衰减（(1−q)·t 每天掉 t/92，国庆 7 天造出 10/5 净利润假告警），
// 改为按先验原样持有、标「待录入」，并且**不给本季达成概率**——v9 这里断言的「概率 <40%」本身就是占位值下的结论。
test('S-3 零实际：按先验持有、标待录入、不给本季概率（不再「刚好达标」也不再逐日下滑）', () => {
  const ctx = ctxAt('2026-08-14T09:30:00');
  const r = projectIndicator('其他新形态GMV', '万元', { Q3: { target: 257.1, actual: 0, as_of: '2026-07-01' } }, ctx);
  assert.equal(r.basis.insufficient_data, true, '应标数据不足（季度已过 25%）');
  assert.equal(r.basis.quarter_state, 'pending_entry');
  assert.ok(r.horizons.every((h) => h.confidence === 'low'), '数据不足 → 全视界 low');
  assert.equal(r.achievement.current_quarter, null, '待录入：不给本季达成概率');
  assert.equal(r.achievement.current_quarter_state.state, 'pending_entry');
  // 同一份输入隔一周：数不动
  const later = projectIndicator('其他新形态GMV', '万元', { Q3: { target: 257.1, actual: 0, as_of: '2026-07-01' } }, ctxAt('2026-08-21T09:30:00'));
  assert.equal(closeQOf(later), closeQOf(r), '零实际期间 p50 不随日历衰减');
});

test('S-3 季初零实际不判数据不足（还没到该录的时候）', () => {
  const r = projectIndicator('GMV', '万元', { Q3: { target: 100, actual: 0, as_of: '2026-07-02' } }, ctxAt('2026-07-05T09:30:00'));
  assert.equal(r.basis.insufficient_data, false, '进度不足 25% 时不判数据不足');
});

test('S-3 告警层跳过数据不足的指标（两端都看）', () => {
  const insuf = JSON.stringify({ basis: { insufficient_data: true } });
  const snap = { p50_year: 100, prob_year: 12, gap_year: 50, model_version: 'v7', horizons_json: insuf };
  const prev = { p50_year: 200, gap_year: 10, model_version: 'v7', snapshot_date: '2026-08-26', horizons_json: '{}' };
  assert.equal(computeMetric('prob_year', snap, null), null, '数据不足 → 不评估达成概率');
  assert.equal(computeMetric('p50_year_drop_pct', snap, prev), null, '数据不足 → 不评估下修');

  // 生产实录 8/18「其他新形态GMV 下修 41.3% / 缺口扩大 82.6%」：
  // 基准（8/11）是 a=0 时的占位值 257.1（旧式恰好等于目标），当期（8/18）是首次录入后的真实值。
  // 拿真实值比占位值，等于把一次「终于有人录数了」印成业务塌方。基准端同样要挡。
  const placeholderPrev = { p50_year: 257.1, gap_year: 0, model_version: 'v7', snapshot_date: '2026-08-11', horizons_json: insuf };
  const realNow = { p50_year: 150.9, gap_year: 106.2, model_version: 'v7', horizons_json: JSON.stringify({ basis: { insufficient_data: false } }) };
  assert.equal(computeMetric('p50_year_drop_pct', realNow, placeholderPrev), null, '基准是占位值 → 不报下修');
  assert.equal(computeMetric('gap_widen_pct', realNow, placeholderPrev), null, '基准是占位值 → 不报缺口扩大');
  // 但当期本身可评估的指标（达成概率）照常算
  assert.ok(computeMetric('prob_year', { ...realNow, prob_year: 30 }, placeholderPrev));
});

/* ── S-4 ─────────────────────────────────────────────────────────── */

const revSnap = (over = {}) => ({
  snapshot_date: '2026-08-27', model_version: 'v7', p50_year: 10377.76, gap_year: -3411.58,
  actual_completed_sum: 7497.86, current_target: 2216.15,
  horizons_json: JSON.stringify({ basis: { year_target: 7877.63 } }), ...over,
});

test('S-4 已完结季度实际被改 → 判定为数据修订', () => {
  const prev = revSnap({ snapshot_date: '2026-08-20', actual_completed_sum: 5555.86, p50_year: 8525.51, gap_year: -1701.33 });
  const cur = revSnap();
  const rev = detectDataRevision(cur, prev);
  assert.ok(rev, '应检出修订');
  assert.equal(rev[0].label, '已完结季度实际');
  assert.equal(rev[0].cur - rev[0].old, 1942);
});

test('S-4 修订期内不报下修/缺口扩大，改报一条 info', () => {
  // 反向修订（误录回退）：完结实际被改小 → 旧逻辑会同时触发 DROP + WIDEN
  const prev = revSnap({ snapshot_date: '2026-08-20', actual_completed_sum: 7497.86, p50_year: 10377.76, gap_year: -3411.58 });
  const cur = revSnap({ actual_completed_sum: 5555.86, p50_year: 8525.51, gap_year: -1701.33 });
  assert.equal(computeMetric('p50_year_drop_pct', cur, prev), null, '数据修订不报下修');
  assert.equal(computeMetric('gap_widen_pct', cur, prev), null, '数据修订不报缺口扩大');
  const m = computeMetric('data_revision', cur, prev);
  assert.equal(m.value, 1);
  assert.equal(m.extra.prevDate, '2026-08-20');
});

test('S-4 目标被改也算修订；两边都没变则不算', () => {
  const prev = revSnap({ snapshot_date: '2026-08-20' });
  assert.ok(detectDataRevision(revSnap({ current_target: 2776.15 }), prev), '本季目标变了 → 修订');
  assert.ok(detectDataRevision(revSnap({ horizons_json: JSON.stringify({ basis: { year_target: 9000 } }) }), prev), '全年目标变了 → 修订');
  assert.equal(detectDataRevision(revSnap(), prev), null, '没变 → 不是修订');
  const m = computeMetric('data_revision', revSnap(), prev);
  assert.equal(m.value, 0, '有基线但无修订应返回 0（让旧的修订说明能自动关闭），不是 null');
});

test('S-4 老快照缺基线列时不判修订，也不吞掉真实下修', () => {
  const prev = { snapshot_date: '2026-08-20', model_version: 'v7', p50_year: 10000, gap_year: 100, horizons_json: '{}' };
  const cur = { snapshot_date: '2026-08-27', model_version: 'v7', p50_year: 9000, gap_year: 1100, horizons_json: '{}' };
  assert.equal(detectDataRevision(cur, prev), null, '缺列 → 不判修订');
  const drop = computeMetric('p50_year_drop_pct', cur, prev);
  assert.ok(drop && Math.abs(drop.value - 10) < 0.01, '真实下修照常报出');
  assert.equal(computeMetric('data_revision', cur, prev), null, '缺基线 → data_revision 判不了（不是 0）');
});

test('S-4 默认规则里有且只有一条 info 级的数据修订规则', () => {
  const { DEFAULT_RULES } = require('../src/services/forecastAlertService');
  const rules = DEFAULT_RULES.filter((r) => r.metric === 'data_revision');
  assert.equal(rules.length, 1);
  assert.equal(rules[0].level, 'info');
  assert.equal(rules[0].cooldown_days, 7, '冷却期须与 7 日对比窗一致，否则同一次修订会连播 7 天');
});

/* ── M-3 回测 ────────────────────────────────────────────────────── */

test('M-3 可比版本世代：v5–v11 同世代，不因 bump 清空样本', () => {
  const { comparableVersions } = snapshotService;
  const gen2 = ['v10', 'v11', 'v5', 'v6', 'v7', 'v8', 'v9'];
  assert.deepEqual(comparableVersions('v7').slice().sort(), gen2);
  assert.deepEqual(comparableVersions('v8').slice().sort(), gen2, 'v9/v10/v11 没有改变聚合主体，仍在 gen2');
  assert.ok(comparableVersions('v7').includes('v5'), '9/2 bump 后 8/19–9/2 的 v5 样本必须仍可比');
  assert.ok(!comparableVersions('v7').includes('v3'), '老口径（含学习会员的 GMV）不可比');
  assert.deepEqual(comparableVersions('v99'), ['v99'], '未登记的版本只与自己可比');
});

test('M-3 horizon 分桶按距季末天数', () => {
  const { bucketOf } = accInternal;
  assert.equal(bucketOf(80).key, 'far');
  assert.equal(bucketOf(61).key, 'far');
  assert.equal(bucketOf(60).key, 'mid');
  assert.equal(bucketOf(30).key, 'mid');
  assert.equal(bucketOf(29).key, 'near');
  assert.equal(bucketOf(0).key, 'near');
});

test('M-3 跨年不重置：Q1 的上一季是去年 Q4，回看窗跨年', () => {
  const { prevQuarterOf, recentQuarters } = accInternal;
  assert.deepEqual(prevQuarterOf('Q1', 2026), { quarter: 'Q4', year: 2025 });
  assert.deepEqual(prevQuarterOf('Q3', 2026), { quarter: 'Q2', year: 2026 });
  const qs = recentQuarters(2026);
  assert.ok(qs.some((q) => q.year === 2025), '回看窗必须跨到上一年');
});

test('M-3 下季视界从 horizons_json 取值，兼容 CPS 的 baseline 结构', () => {
  const { forecastValueOf } = accInternal;
  assert.equal(forecastValueOf({ p50_quarter: 10 }, 'current_quarter'), 10);
  assert.equal(forecastValueOf({ p50_year: 40 }, 'full_year'), 40);
  assert.equal(forecastValueOf({ horizons_json: JSON.stringify({ horizons: [{ key: 'next_quarter', p50: 22 }] }) }, 'next_quarter'), 22);
  assert.equal(forecastValueOf({ horizons_json: JSON.stringify({ horizons: [{ key: 'next_quarter', baseline: { p50: 33 } }] }) }, 'next_quarter'), 33);
  assert.equal(forecastValueOf({ horizons_json: 'not json' }, 'next_quarter'), null);
});

/* ── M-4 双向校准 ────────────────────────────────────────────────── */

// v10：全年 MAPE 双向校准退役（要等满一年才有样本），改为离线回放残差给的逐季宽度，
// 全年 σ = √Σσ_q² 只累加未来季度。这里验证「残差宽 → 区间宽、残差窄 → 区间窄、没有残差 → 回落常数」。
function yearBand(resid) {
  const r = projectIndicator('GMV', '万元', {
    Q1: { target: 100, actual: 105 }, Q2: { target: 110, actual: 112 },
    Q3: { target: 120, actual: 80, as_of: '2026-09-01' }, Q4: { target: 130, actual: 0 },
  }, ctxAt('2026-09-02T09:30:00', { resid }));
  const h = r.horizons.find((x) => x.key === 'full_year');
  return { u: (h.p75 - h.p50) / h.p50, src: r.basis.interval_source };
}
const residOf = (h) => ({ cq: { far: { h50: h, h80: h * 1.9, n: 50 }, mid: { h50: h, h80: h * 1.9, n: 50 }, near: { h50: h, h80: h * 1.9, n: 50 } }, next: { h50: h, h80: h * 1.9, n: 50 }, zs: null });

test('M-4 → v10 区间来自回放残差：残差越大越宽，没有残差回落常数', () => {
  const base = yearBand(null);
  const wide = yearBand(residOf(0.4));
  const narrow = yearBand(residOf(0.03));
  assert.equal(base.src, 'fallback');
  assert.equal(wide.src, 'empirical');
  assert.ok(wide.u > narrow.u, `残差大应更宽（${narrow.u.toFixed(3)} → ${wide.u.toFixed(3)}）`);
  assert.ok(narrow.u > 0, '再准也不会收成 0（只要还有未来季度）');
});

/* ── M-7 录入后重拍 ──────────────────────────────────────────────── */

test('M-7 录入后重拍：测试环境默认不挂定时器，显式开启才生效', () => {
  const { scheduleSnapshotRebuild } = snapshotService;
  assert.equal(process.env.NODE_ENV, 'test');
  assert.equal(scheduleSnapshotRebuild('unit'), false, '测试环境默认关闭');
  process.env.FORECAST_SNAPSHOT_ON_WRITE = 'true';
  process.env.FORECAST_SNAPSHOT_DEBOUNCE_MS = '5';
  try {
    assert.equal(scheduleSnapshotRebuild('unit'), true, '显式开启后应登记');
  } finally {
    process.env.FORECAST_SNAPSHOT_ON_WRITE = 'false';
    delete process.env.FORECAST_SNAPSHOT_DEBOUNCE_MS;
  }
});

/* ── M-11 单位一致性 ─────────────────────────────────────────────── */

test('M-11 同名指标单位不一致时不聚合，只留痕', () => {
  const rows = [
    { id: 1, dept_id: 1, quarter: 'Q3', indicator_name: '订单量', unit: '万单', target: 40, actual: 41 },
    { id: 2, dept_id: 2, quarter: 'Q3', indicator_name: '订单量', unit: '万单', target: 10, actual: 9 },
    { id: 3, dept_id: 3, quarter: 'Q3', indicator_name: '订单量', unit: '个', target: 5000, actual: 4800 },
  ];
  const { byIndicator, unitConflicts } = aggregateRows(rows, true);
  const agg = byIndicator.get('订单量');
  assert.equal(agg.perQ.Q3.actual, 50, '异单位行(4800 个)不得混进万单口径');
  const c = unitConflicts.get('订单量');
  assert.equal(c.dropped, 1);
  assert.deepEqual(c.others, ['个']);
});

test('M-11 单位一致时行为不变（不误伤）', () => {
  const rows = [
    { id: 1, dept_id: 1, quarter: 'Q3', indicator_name: 'GMV', unit: '万元', target: 100, actual: 60 },
    { id: 2, dept_id: 2, quarter: 'Q3', indicator_name: 'GMV', unit: '万元', target: 50, actual: 40 },
  ];
  const { byIndicator, unitConflicts } = aggregateRows(rows, true);
  assert.equal(byIndicator.get('GMV').perQ.Q3.actual, 100);
  assert.equal(unitConflicts.size, 0);
  assert.deepEqual(dominantUnitOf(rows).get('GMV'), { unit: '万元', others: [] });
});

test('M-11 观测日按参与行里最新的一个', () => {
  const rows = [
    { id: 1, dept_id: 1, quarter: 'Q3', indicator_name: 'GMV', unit: '万元', target: 100, actual: 60 },
    { id: 2, dept_id: 2, quarter: 'Q3', indicator_name: 'GMV', unit: '万元', target: 50, actual: 40 },
  ];
  const asOf = new Map([[1, '2026-08-20'], [2, '2026-09-01']]);
  const { byIndicator } = aggregateRows(rows, true, asOf);
  assert.equal(byIndicator.get('GMV').perQ.Q3.as_of, '2026-09-01', '合计值最后一次变化即最新的那天');
});

/* ── 辅助函数 ────────────────────────────────────────────────────── */

test('capConf 只降不升；quarterProgressAt 按当日结束算', () => {
  assert.equal(capConf('high', 'low'), 'low');
  assert.equal(capConf('low', 'high'), 'low');
  assert.equal(capConf('medium', 'high'), 'medium');
  assert.equal(quarterProgressAt(null, 'Q3', 2026), null);
  const p = quarterProgressAt('2026-07-01', 'Q3', 2026);
  assert.ok(p > 0 && p < 0.02, `Q3 第一天结束时进度约 1/92（实际 ${p}）`);
  assert.equal(quarterProgressAt('2026-09-30', 'Q3', 2026), 1);
});
