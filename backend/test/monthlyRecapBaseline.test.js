/**
 * 周报月度回顾的月初基线（2026-09-04 S3）
 * ------------------------------------------------------------------
 * 月度部门 GMV 由周报快照差分重建：本月新增 = 月末快照累计 − 月初(上月末)快照累计。
 * 此前月初基线被 stale 守卫判掉后返回 null，sameQ(endSnap, null) 恒 false，
 * 于是**整季累计**被当成「当月新增」且 has_data=true。锁死：
 *  1. 正常两份快照 → 差分正确（对照：8 月 955 万）；
 *  2. 非季首月缺基线 → has_data:false 且 reason 说明「缺少月初基线快照」；
 *  3. 最新一份 stale 时回退到同周更早的非 stale 快照；
 *  4. 季首月不需要基线，当月新增 = 季度累计。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment');

const { sequelize, WeeklyReport } = require('../src/models');
const { _internal } = require('../src/services/weeklyReportService');
const { buildMonthlyKpiRecap, loadReportKpiSnapshot } = _internal;

const scope = { deptFilter: null, excludeDeptIds: [], pred: () => true };

function rows(a1, a2) {
  return [
    { dept_id: 1, dept_name: '拓展组', indicator: 'GMV', unit: '万元', target: 2000, actual: a1, completion_rate: 0 },
    { dept_id: 2, dept_name: '私域组', indicator: 'GMV', unit: '万元', target: 500, actual: a2, completion_rate: 0 },
    { dept_id: 1, dept_name: '拓展组', indicator: '净利润', unit: '万元', target: 100, actual: 50, completion_rate: 0 },
  ];
}
function report(weekEnd, generatedAt, kpiRows) {
  return WeeklyReport.create({
    week_start: moment(weekEnd).subtract(6, 'days').format('YYYY-MM-DD'),
    week_end: weekEnd,
    content_json: { week_end: weekEnd, kpi_summary: kpiRows },
    generated_at: new Date(`${generatedAt}T10:00:00`),
  });
}

test.before(async () => { await sequelize.sync({ force: true }); });
test.after(async () => { await sequelize.close(); });
test.beforeEach(async () => { await WeeklyReport.destroy({ where: {}, truncate: true }); });

test('S3 对照：7 月末与 8 月末快照都在 → 8 月新增 = 差分 955', async () => {
  await report('2026-07-26', '2026-07-27', rows(400, 100));
  await report('2026-08-30', '2026-08-31', rows(1200, 255));
  const r = await buildMonthlyKpiRecap(moment('2026-08-15'), scope);
  assert.equal(r.has_data, true);
  assert.equal(r.total_gmv_inc, 955);
  assert.deepEqual(r.departments.map((d) => [d.dept_id, d.gmv_inc]), [[1, 800], [2, 155]]);
  assert.deepEqual(r.snapshot_dates, { month_end: '2026-08-30', month_start: '2026-07-26' });
});

test('S3 非季首月缺月初基线 → has_data:false，绝不把整季累计当成当月新增', async () => {
  await report('2026-06-28', '2026-06-29', rows(50, 10));      // Q2，不能当 8 月的基线
  await report('2026-08-30', '2026-08-31', rows(1200, 255));
  const r = await buildMonthlyKpiRecap(moment('2026-08-15'), scope);
  assert.equal(r.has_data, false);
  assert.match(r.reason, /缺少月初基线快照/);
  assert.equal(r.total_gmv_inc, undefined, '缺基线时不得输出 1455 这类整季累计');
});

test('S3 月初基线被判 stale 时回退到同周更早的非 stale 快照，而不是直接放弃', async () => {
  await report('2026-07-26', '2026-07-27', rows(400, 100));    // 当周生成：口径正确
  await report('2026-07-26', '2026-08-20', rows(999, 999));    // 事后补生成（25 天）：口径可疑
  await report('2026-08-30', '2026-08-31', rows(1200, 255));

  const snap = await loadReportKpiSnapshot('2026-08-01', false, scope.pred);
  assert.equal(snap.week_end, '2026-07-26');
  assert.equal(snap.rows.find((x) => x.dept_id === 1).actual, 400, '应取到非 stale 那份');

  const r = await buildMonthlyKpiRecap(moment('2026-08-15'), scope);
  assert.equal(r.has_data, true);
  assert.equal(r.total_gmv_inc, 955);
});

test('S3 全部候选都 stale → 视为缺基线（不拿可疑快照差分）', async () => {
  await report('2026-07-26', '2026-08-20', rows(999, 999));
  await report('2026-08-30', '2026-08-31', rows(1200, 255));
  assert.equal(await loadReportKpiSnapshot('2026-08-01', false, scope.pred), null);
  const r = await buildMonthlyKpiRecap(moment('2026-08-15'), scope);
  assert.equal(r.has_data, false);
  assert.match(r.reason, /缺少月初基线快照/);
});

test('S3 季首月不需要基线：当月新增 = 本季累计；上月(季末月)环比按其自身季度差分', async () => {
  await report('2026-05-31', '2026-06-01', rows(600, 250));    // Q2 5 月末
  await report('2026-06-28', '2026-06-29', rows(700, 300));    // Q2 6 月末
  await report('2026-07-26', '2026-07-27', rows(400, 100));    // Q3 7 月末
  const r = await buildMonthlyKpiRecap(moment('2026-07-15'), scope);
  assert.equal(r.has_data, true);
  assert.equal(r.total_gmv_inc, 500, '7 月是季首月，新增就是 Q3 累计');
  assert.equal(r.snapshot_dates.month_start, null);
  // 6 月新增 = 6 月末 − 5 月末 = 150；环比 = 500 − 150
  assert.equal(r.total_gmv_inc_mom, 350);
});

test('S3 月初基线离月初太远（超过允许滞后）→ 不能当基线', async () => {
  await report('2026-07-12', '2026-07-13', rows(300, 80));     // 距 8/1 已 20 天
  await report('2026-08-30', '2026-08-31', rows(1200, 255));
  const r = await buildMonthlyKpiRecap(moment('2026-08-15'), scope);
  assert.equal(r.has_data, false);
  assert.match(r.reason, /缺少月初基线快照/);
});
