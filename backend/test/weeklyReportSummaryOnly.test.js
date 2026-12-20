/**
 * 审计 R4 P1-13：周报只取 ASO/CPS 看板的摘要字段，不再为每个区间跑完整看板聚合。
 *  - summary_only=true 的 summary/trend/keyword_changes（ASO）与 period/trend/top_channels/day_over_day/alert_count（CPS）
 *    必须与完整看板逐字段一致；跳过的月度/基线/排名分布/年度季度累计等返回 null（兼容结构）。
 *  - 周报调用时全部带 summary_only；查询数明显低于完整看板。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.AUDIT_MODE = '1';
process.env.AI_LLM_BASE_URL = 'http://127.0.0.1:9';
delete process.env.AI_LLM_API_KEY;

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  sequelize, Department, Kpi, CpsChannel, CpsProduct, CpsDailyMetric, CpsAlertEvent,
  AsoProduct, AsoKeyword, AsoDailyKeywordMetric,
} = require('../src/models');
const asoDashboardService = require('../src/services/asoDashboardService');
const cpsDashboardService = require('../src/services/cpsDashboardService');
const weeklyReportService = require('../src/services/weeklyReportService');

function capture() {
  const queries = [];
  const logger = (sql) => { if (typeof sql === 'string') queries.push(sql); };
  const prevLogging = sequelize.options.logging;
  const prevQuery = { ...(sequelize.options.query || {}) };
  sequelize.options.logging = logger;
  sequelize.options.query = { ...prevQuery, logging: logger };
  return {
    queries,
    restore() {
      sequelize.options.logging = prevLogging;
      sequelize.options.query = prevQuery;
    },
  };
}

const dayRow = (date, ns, rc, amount) => ({
  stat_date: date, channel_id: 1, product_id: 1,
  new_sign_count: ns, new_refund_count: 1, renewal_count: rc,
  renewal_refund_count: 0, after_sale_refund_count: 1, unit_price: 50,
  new_sign_amount: amount / 2, new_refund_amount: 25, renewal_amount: amount / 2,
  renewal_refund_amount: 0, actual_count: ns + rc - 1, actual_amount: amount,
});
const asoRow = (date, productId, keywordId, rank, t1, t3, volume, cost) => ({
  stat_date: date, product_id: productId, keyword_id: keywordId,
  current_rank: rank, best_rank: rank, is_t1: t1, is_t3: t3, is_covered: true,
  today_volume: volume, yesterday_volume: volume, cost_amount: cost,
});

test.before(async () => {
  await sequelize.sync({ force: true });
  await CpsChannel.create({ id: 1, code: 'ch1', name: '渠道一', status: 'active' });
  await CpsProduct.create({ id: 1, code: 'pr1', name: '产品一', unit_price: 50, status: 'active' });
  for (const [d, ns, rc, amount] of [
    ['2026-12-01', 10, 20, 1500], ['2026-12-08', 12, 22, 1700], ['2026-12-09', 11, 21, 1600],
    ['2026-12-12', 13, 23, 1800], ['2026-12-13', 14, 24, 1900],
  ]) await CpsDailyMetric.create(dayRow(d, ns, rc, amount));
  await CpsAlertEvent.create({ rule_code: 'R1', level: 'warning', stat_date: '2026-12-09', title: 't', message: 'm', status: 'open' });

  await AsoProduct.create({ id: 1, code: 'app1', name: '应用一', status: 'active' });
  await AsoKeyword.bulkCreate([
    { id: 1, product_id: 1, keyword: '词一', status: 'active' },
    { id: 2, product_id: 1, keyword: '词二', status: 'active' },
  ]);
  await AsoDailyKeywordMetric.bulkCreate([
    asoRow('2026-12-01', 1, 1, 3, false, false, 100, 10),
    asoRow('2026-12-01', 1, 2, 12, false, false, 80, 8),
    asoRow('2026-12-08', 1, 1, 1, true, true, 200, 20),
    asoRow('2026-12-08', 1, 2, 2, false, false, 90, 9),
    asoRow('2026-12-13', 1, 1, 1, true, true, 220, 22),
    asoRow('2026-12-13', 1, 2, 4, false, false, 95, 9),
  ]);
});
test.after(async () => { await sequelize.close(); });

test('ASO summary_only：关键字段与完整看板一致，附带月度/基线/排名分布跳过', async () => {
  const q = { start_date: '2026-12-08', end_date: '2026-12-13' };
  const capFull = capture();
  let full;
  try { full = await asoDashboardService.getDashboard(q); } finally { capFull.restore(); }
  const capLite = capture();
  let lite;
  try { lite = await asoDashboardService.getDashboard({ ...q, summary_only: true }); } finally { capLite.restore(); }

  assert.deepEqual(lite.summary, full.summary);
  assert.deepEqual(lite.trend, full.trend);
  assert.deepEqual(lite.keyword_changes, full.keyword_changes);
  assert.ok(full.monthly, '完整看板仍返回月度块');
  assert.equal(lite.monthly, null);
  assert.equal(lite.rank_buckets, null);
  assert.deepEqual(lite.baseline, []);
  assert.ok(capLite.queries.length < capFull.queries.length,
    `summary_only 查询应更少：${capLite.queries.length} vs ${capFull.queries.length}`);
  assert.ok(full.summary.optimized_keywords === 2 && full.summary.t3_keywords === 1);
});

test('CPS summary_only：period/trend/top_channels/day_over_day/alert_count 与完整看板一致，附带聚合跳过', async () => {
  const q = { __scoped: true, start_date: '2026-12-08', end_date: '2026-12-13', granularity: 'day' };
  const capFull = capture();
  let full;
  try { full = await cpsDashboardService.getDashboard(q); } finally { capFull.restore(); }
  const capLite = capture();
  let lite;
  try { lite = await cpsDashboardService.getDashboard({ ...q, summary_only: true }); } finally { capLite.restore(); }

  for (const key of ['period', 'trend', 'top_channels', 'day_over_day', 'alert_count']) {
    assert.deepEqual(lite[key], full[key], `${key} 必须一致`);
  }
  assert.ok(full.yearly && full.quarterly && full.daily && full.total, '完整看板仍返回附带聚合');
  assert.equal(lite.yearly, null);
  assert.equal(lite.quarterly, null);
  assert.equal(lite.daily, null);
  assert.equal(lite.total, null);
  assert.equal(lite.channel_count, null);
  assert.ok(capLite.queries.length < capFull.queries.length,
    `summary_only 查询应更少：${capLite.queries.length} vs ${capFull.queries.length}`);
});

test('周报所有 ASO/CPS 看板调用都带 summary_only，且业务摘要字段与完整看板口径一致', async () => {
  const dept = await Department.create({ name: '合成组-周报', type: 'team' });
  await Kpi.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, indicator_name: 'GMV', target: 100, actual: 80, unit: '万元' });
  const asoCalls = [];
  const cpsCalls = [];
  const origAso = asoDashboardService.getDashboard;
  const origCps = cpsDashboardService.getDashboard;
  asoDashboardService.getDashboard = (arg) => { asoCalls.push(arg); return origAso(arg); };
  cpsDashboardService.getDashboard = (arg) => { cpsCalls.push(arg); return origCps(arg); };
  try {
    const report = await weeklyReportService.generateWeeklyReportData(
      new Date('2026-12-07T00:00:00+08:00'),
      new Date('2026-12-13T23:59:59+08:00'),
      dept.id, false, { includeAso: true, includeCps: true },
    );
    assert.ok(asoCalls.length >= 2 && cpsCalls.length >= 2);
    assert.ok(asoCalls.every((a) => a.summary_only === true), 'ASO 调用必须全部 summary_only');
    assert.ok(cpsCalls.every((a) => a.summary_only === true), 'CPS 调用必须全部 summary_only');

    const aso = report.business_summary.aso;
    assert.equal(aso.has_data, true);
    assert.equal(aso.current.optimized_keywords, 2);
    assert.equal(aso.current.t3_keywords, 1);
    assert.equal(aso.delta.optimized_keywords, 0);

    const cps = report.business_summary.cps;
    assert.equal(cps.has_data, true);
    // 12-08..12-13: 1700+1600+1800+1900 = 7000；前一周 12-01..12-06: 1500
    assert.equal(cps.current.actual_amount, 7000);
    assert.equal(cps.compare.actual_amount, 1500);
    assert.equal(cps.delta.actual_amount, 5500);
    assert.equal(cps.alerts.alert_count, 1);
  } finally {
    asoDashboardService.getDashboard = origAso;
    cpsDashboardService.getDashboard = origCps;
  }
});
