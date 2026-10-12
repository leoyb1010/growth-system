/**
 * 离线回放回测（v10 P1-5/P1-6）+ 告警侧 v10 改动（P1-7/P1-8）
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const { sequelize, ForecastSnapshot, ForecastBacktestRun } = require('../src/models');
const bt = require('../src/services/forecastBacktestService');
const { _internal: B } = bt;
const { findTrendBase } = require('../src/services/forecastSnapshotService');
const alert = require('../src/services/forecastAlertService');
const { computeMetric, detectDataRevision, downgradeReason } = alert._internal;
const { _internal: ctrl } = require('../src/controllers/forecastAlertController');

const utc = (d, h = 2) => `${d} ${String(h).padStart(2, '0')}:00:00.000 +00:00`;
function addDays(day, n) { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }

/** 合成数据：两个部门的 GMV，Q2/Q3 每周录一次（累计），Q3 季末最后一周节后补录 */
function synthetic() {
  const kpis = []; const logs = []; let logId = 1;
  const mk = (id, dept, quarter, target, finalActual, start, end, lastEntry) => {
    kpis.push({ id, dept_id: dept, quarter, year: 2026, indicator_name: 'GMV', unit: '万元', target, actual: finalActual, created_at: utc(start, 1), deleted_at: null });
    logs.push({ id: logId++, record_id: id, action: 'create', old_values: null, new_values: JSON.stringify({ actual: 0, target }), created_at: utc(start, 1) });
    let prev = 0;
    const days = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
    for (let d = 7; d < days; d += 7) {
      const day = addDays(start, d);
      if (lastEntry && day > lastEntry) break;
      const v = Math.round(finalActual * (d / days) * 100) / 100;
      logs.push({ id: logId++, record_id: id, action: 'update', old_values: JSON.stringify({ actual: prev, target }), new_values: JSON.stringify({ actual: v, target }), created_at: utc(day) });
      prev = v;
    }
    if (lastEntry) {
      logs.push({ id: logId++, record_id: id, action: 'update', old_values: JSON.stringify({ actual: prev, target }), new_values: JSON.stringify({ actual: finalActual, target }), created_at: utc(addDays(end, 8)) });
    } else {
      logs.push({ id: logId++, record_id: id, action: 'update', old_values: JSON.stringify({ actual: prev, target }), new_values: JSON.stringify({ actual: finalActual, target }), created_at: utc(end, 9) });
    }
  };
  mk(1, 1, 'Q2', 1500, 1800, '2026-04-01', '2026-06-30');
  mk(2, 1, 'Q3', 1900, 1600, '2026-07-01', '2026-09-30', '2026-09-24');
  mk(3, 2, 'Q2', 100, 800, '2026-04-01', '2026-06-30');
  mk(4, 2, 'Q3', 120, 1000, '2026-07-01', '2026-09-30', '2026-09-24');
  // Q4 行：季初建、暂无录入
  kpis.push({ id: 5, dept_id: 1, quarter: 'Q4', year: 2026, indicator_name: 'GMV', unit: '万元', target: 1900, actual: 0, created_at: utc('2026-04-01', 1), deleted_at: null });
  logs.push({ id: logId++, record_id: 5, action: 'create', old_values: null, new_values: JSON.stringify({ actual: 0, target: 1900 }), created_at: utc('2026-04-01', 1) });
  kpis.push({ id: 6, dept_id: 2, quarter: 'Q4', year: 2026, indicator_name: 'GMV', unit: '万元', target: 120, actual: 0, created_at: utc('2026-04-01', 1), deleted_at: null });
  logs.push({ id: logId++, record_id: 6, action: 'create', old_values: null, new_values: JSON.stringify({ actual: 0, target: 120 }), created_at: utc('2026-04-01', 1) });
  logs.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id - b.id));
  return { kpis, logs, depts: [{ id: 1, name: '拓展组' }, { id: 2, name: '运营组' }] };
}

test.before(async () => { await sequelize.sync({ force: true }); });
test.after(async () => { await sequelize.close(); });

/* ── 输入还原 ── */

test('回放还原：create/update/delete 时间线、审计前已存在的行、同主键重复只认后建', () => {
  const kpis = [
    { id: 10, dept_id: 1, quarter: 'Q3', year: 2026, indicator_name: 'GMV', unit: '万元', target: 100, actual: 90, created_at: utc('2026-01-01'), deleted_at: null },
    { id: 11, dept_id: 1, quarter: 'Q3', year: 2026, indicator_name: '净利润', unit: '万元', target: 50, actual: 40, created_at: utc('2026-07-01'), deleted_at: utc('2026-08-01') },
    { id: 12, dept_id: 1, quarter: 'Q3', year: 2026, indicator_name: 'GMV', unit: '万元', target: 100, actual: 95, created_at: utc('2026-07-10'), deleted_at: null },
  ];
  const logs = [
    { id: 1, record_id: 10, action: 'update', old_values: '{"actual":10,"target":100}', new_values: '{"actual":30,"target":100}', created_at: utc('2026-07-05') },
    { id: 2, record_id: 11, action: 'create', old_values: null, new_values: '{"actual":0,"target":50}', created_at: utc('2026-07-01') },
    { id: 3, record_id: 11, action: 'update', old_values: '{"actual":0}', new_values: '{"actual":20}', created_at: utc('2026-07-15') },
    { id: 4, record_id: 11, action: 'delete', old_values: '{"actual":20}', new_values: null, created_at: utc('2026-08-01') },
  ];
  const tl = B.buildTimelines(kpis, logs);
  const at = (day) => new Date(`${day}T12:00:00Z`);
  assert.deepEqual(
    { ...B.stateAt(tl.get(10), at('2026-07-01')), asOf: undefined },
    { exists: true, actual: 10, target: 100, asOf: undefined }, '审计前已存在：取首条日志的旧值');
  assert.equal(B.stateAt(tl.get(10), at('2026-07-06')).actual, 30);
  assert.equal(B.stateAt(tl.get(10), at('2026-07-06')).asOf, '2026-07-05');
  assert.equal(B.stateAt(tl.get(11), at('2026-06-30')).exists, false, '建之前不存在');
  assert.equal(B.stateAt(tl.get(11), at('2026-07-20')).actual, 20);
  assert.equal(B.stateAt(tl.get(11), at('2026-08-02')).exists, false, '删后不存在');
  const { rows } = B.rowsAt(tl, at('2026-07-20'));
  const gmv = rows.filter((r) => r.indicator_name === 'GMV');
  assert.equal(gmv.length, 1, '同主键两行只认后建');
  assert.equal(gmv[0].id, 12);
});

/* ── 回放 + 评估 ── */

test('回放回测：可对账季度、MAPE/覆盖/Brier、切换跳变 ≈ 0、先验权重灵敏度', async () => {
  const inputs = synthetic();
  const r = await bt.computeBacktest({ inputs, today: '2026-10-20', sweep: true });
  assert.deepEqual(r.eligible_quarters, ['2026-Q2', '2026-Q3']);
  const s = r.summary.series['company|0|GMV'];
  assert.ok(s, '公司 GMV 序列');
  assert.equal(s.label, '2026-Q3');
  assert.ok(s.samples > 80);
  for (const k of ['cover50_pct', 'cover80_pct']) assert.ok(s[k] >= 0 && s[k] <= 100);
  assert.ok(s.mape_pct >= 0);
  assert.ok(r.summary.series['dept|1|GMV'] && r.summary.series['dept|2|GMV']);
  assert.ok(r.residual_model.pooled.cq.near.h50 > 0);
  const jumps = r.switch_jumps.filter((j) => j.from === '2026-09-30');
  assert.ok(jumps.length >= 1, '应有 9/30→10/1 的切换样本');
  for (const j of jumps) assert.ok(j.jump_pct < 1, `${j.key} 切换跳变 ${j.jump_pct}%`);
  assert.equal(r.prior_weight_sweep.length, 5);
  assert.ok(r.prior_weight_sweep.every((x) => x.mape_all_pct != null));
});

test('残差模型：样本少的序列向全体收缩', () => {
  const mk = (key, n, res, bucket = 'mid') => Array.from({ length: n }, (_, i) => ({ key, label: '2026-Q3', bucket, res: res * (i % 2 ? 1 : -1) }));
  const samples = { cq: [...mk('a', 200, 0.1), ...mk('b', 7, 0.5)], next: [] };
  const m = B.buildResidualModel(samples);
  const pool = m.pooled.cq.mid.h50;
  const b = m.series.b.cq.mid.h50;
  assert.ok(b < 0.5 && b > pool, `薄样本序列 ${b} 应介于全体 ${pool} 与自身 0.5 之间、靠近全体`);
  assert.ok(Math.abs(m.series.a.cq.mid.h50 - 0.1) < 0.02, '厚样本序列基本是自己');
  assert.equal(m.pooled.cq.far, null, '桶内样本不足 → 不给经验宽度（引擎回落常数）');
});

/* ── 落库 + 引擎读取 ── */

test('runAndPersist 落库、getResidualModel 读缓存；空库不报错', async () => {
  bt.resetCache();
  const res = await bt.runAndPersist({ today: '2026-10-20' });
  assert.ok(res);
  const row = await ForecastBacktestRun.findOne({ raw: true });
  assert.equal(row.run_date, '2026-10-20');
  const again = await bt.runAndPersist({ today: '2026-10-20' });
  assert.ok(again);
  assert.equal(await ForecastBacktestRun.count(), 1, '同日同版本原地更新');
  const model = await bt.getResidualModel();
  assert.ok(model === null || typeof model === 'object');
});

/* ── 趋势基准：版本切换 ── */

test('findTrendBase：版本切换当天无基准；之后以新版首份快照为基准', async () => {
  const mk = (date, version) => ForecastSnapshot.create({ snapshot_date: date, scope_type: 'company', scope_id: 0, indicator: 'X', unit: '万元', year: 2026, p50_year: 100, model_version: version, horizons_json: '{}' });
  await mk('2026-10-05', 'v9');
  await mk('2026-10-12', 'v10');
  const sw = await findTrendBase({ scope_type: 'company', scope_id: 0, indicator: 'X', compareDate: '2026-10-05', day: '2026-10-12', model_version: 'v10' });
  assert.equal(sw.versionChanged, true);
  await mk('2026-10-13', 'v10');
  const next = await findTrendBase({ scope_type: 'company', scope_id: 0, indicator: 'X', compareDate: '2026-10-06', day: '2026-10-13', model_version: 'v10' });
  assert.equal(next.rebased, true);
  assert.equal(String(next.prev.snapshot_date), '2026-10-12');
});

/* ── 告警 ── */

const snapWith = (basis, extra = {}) => ({ model_version: 'v10', horizons_json: JSON.stringify({ basis }), ...extra });

test('季度告警：时间过半、状态正常才评估；待录入 / 数据不足 / 前半季 不评估', () => {
  const ok = computeMetric('prob_quarter', snapWith({ time_progress_pct: 60, quarter_state: 'normal', current_quarter: 'Q4', current_target: 100 }, { prob_quarter: 22, p50_quarter: 80 }), null);
  assert.equal(ok.value, 22);
  assert.equal(computeMetric('prob_quarter', snapWith({ time_progress_pct: 40, quarter_state: 'normal' }, { prob_quarter: 22 }), null), null);
  assert.equal(computeMetric('prob_quarter', snapWith({ time_progress_pct: 60, quarter_state: 'pending_entry' }, { prob_quarter: 22 }), null), null);
  assert.equal(computeMetric('prob_quarter', snapWith({ time_progress_pct: 60, quarter_state: 'normal' }, { prob_quarter: null }), null), null);
  const rule = alert.DEFAULT_RULES.find((r) => r.code === 'FC_PROB_QUARTER_LOW');
  assert.equal(rule.metric, 'prob_quarter');
  assert.equal(rule.operator, '<');
  assert.equal(Number(rule.threshold_value), 30);
});

test('告警降级：节假日当天 / 本季待录入 / 节后待补录 → 降级理由', () => {
  assert.equal(downgradeReason(snapWith({ quarter_state: 'normal', data_as_of: '2026-10-01' }), '2026-10-05'), '节假日期间');
  assert.equal(downgradeReason(snapWith({ quarter_state: 'pending_entry' }), '2026-10-12'), '本季待录入');
  assert.equal(downgradeReason(snapWith({ quarter_state: 'normal', data_as_of: '2026-09-24' }), '2026-10-09'), '节后数据待补录');
  assert.equal(downgradeReason(snapWith({ quarter_state: 'normal', data_as_of: '2026-10-09' }), '2026-10-12'), null);
  assert.equal(downgradeReason(snapWith({ quarter_state: 'normal', data_as_of: '2026-06-01' }), '2026-08-20'), null, '很久以前的观测点不算节后补录');
});

test('季末补录不是「历史修订」：补录窗内已完结季度实际的变化不判修订', () => {
  const prev = { actual_completed_sum: 7391, current_target: 2011, horizons_json: JSON.stringify({ basis: { current_quarter: 'Q4', year_target: 6704, backfill: { quarter: 'Q3', recorded: 2460 } } }) };
  const cur = { actual_completed_sum: 7551, current_target: 2011, horizons_json: JSON.stringify({ basis: { current_quarter: 'Q4', year_target: 6704 } }) };
  assert.equal(detectDataRevision(cur, prev), null);
  const prevNoBf = { ...prev, horizons_json: JSON.stringify({ basis: { current_quarter: 'Q4', year_target: 6704 } }) };
  assert.ok(detectDataRevision(cur, prevNoBf), '不在补录窗：照常判修订');
});

/* ── 接口范围 ── */

test('/forecast/backtest 范围收窄：部门用户只拿本部门序列，无部门失败关闭', () => {
  const run = {
    run_date: '2026-10-12', summary: { series: { 'company|0|GMV': {}, 'dept|1|GMV': {}, 'dept|2|GMV': {} }, pooled: { mape_pct: 1 }, by_bucket: [{}] },
    switch_jumps: [{ key: 'company|0|GMV' }, { key: 'dept|1|GMV' }], prior_weight_sweep: [{ w: 0 }],
  };
  const all = ctrl.filterBacktestForScope(run, { user: { role: 'admin' }, access: { dataScopeType: 'all' } });
  assert.equal(Object.keys(all.summary.series).length, 3);
  assert.ok(all.prior_weight_sweep);
  const dept = ctrl.filterBacktestForScope(run, { user: { role: 'dept_manager', dept_id: 1 }, access: { dataScopeType: 'dept' } });
  assert.deepEqual(Object.keys(dept.summary.series), ['dept|1|GMV']);
  assert.equal(dept.summary.pooled, null);
  assert.equal(dept.prior_weight_sweep, null);
  assert.deepEqual(dept.switch_jumps.map((j) => j.key), ['dept|1|GMV']);
  const none = ctrl.filterBacktestForScope(run, { user: { role: 'dept_staff' }, access: { dataScopeType: 'dept' } });
  assert.deepEqual(Object.keys(none.summary.series), []);
});
