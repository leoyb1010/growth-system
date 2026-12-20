/**
 * 审计 R4 P1-7 / P1-9
 *  P1-7：CPS 跨季/跨年快照期间对齐——horizons 按快照日所在自然期生成，数据锚点仍在真实数据日；
 *        快照行 year / p50_year / horizons range 不再带上一季/上一年的期间。
 *  P1-9：日模型只使用截至末尾的连续自然日序列，离散 7 天不再被当成连续 7 天。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, CpsChannel, CpsProduct, CpsDailyMetric, ForecastSnapshot } = require('../src/models');
const cpsForecastService = require('../src/services/cpsForecastService');
const forecastSnapshotService = require('../src/services/forecastSnapshotService');
const dashboardForecastService = require('../src/services/dashboardForecastService');
const { computeMetric } = require('../src/services/forecastAlertService')._internal;
const { CPS_INDICATOR } = forecastSnapshotService;

const dayRow = (date, amount = 1000) => ({
  stat_date: date, channel_id: 1, product_id: 1,
  new_sign_count: 10, new_refund_count: 1, renewal_count: 10,
  renewal_refund_count: 0, after_sale_refund_count: 0, unit_price: 50,
  new_sign_amount: amount / 2, new_refund_amount: 25, renewal_amount: amount / 2,
  renewal_refund_amount: 0, actual_count: 20, actual_amount: amount,
});
async function seedDates(dates, amount = 1000) {
  await CpsDailyMetric.destroy({ where: {}, force: true });
  await CpsDailyMetric.bulkCreate(dates.map((d) => dayRow(d, amount)));
}
const range = (start, count) => Array.from({ length: count }, (_, i) => {
  const d = new Date(`${start}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + i);
  return d.toISOString().slice(0, 10);
});

test.before(async () => {
  await sequelize.sync({ force: true });
  await CpsChannel.create({ id: 1, code: 'ch1', name: '渠道一', status: 'active' });
  await CpsProduct.create({ id: 1, code: 'pr1', name: '产品一', unit_price: 50, status: 'active' });
});
test.after(async () => { test.mock.timers.reset(); await sequelize.close(); });

test('P1-7 horizon_as_of：跨年快照仍按快照日给 2027 视界，模型输入仍锚在最新数据日', async () => {
  await seedDates(range('2026-12-21', 10)); // 12-21..12-30
  const plain = await cpsForecastService.getForecast({ as_of: '2026-12-30' });
  assert.equal(plain.as_of, '2026-12-30');
  const plainHs = Object.fromEntries(plain.horizons.map((h) => [h.key, h]));
  assert.deepEqual(plainHs.full_year.range, { start: '2026-01-01', end: '2026-12-31' });
  assert.equal(plainHs.current_quarter.range.start, '2026-10-01');
  assert.equal(plainHs.current_quarter.actual_to_date, 10000);

  const aligned = await cpsForecastService.getForecast({ as_of: '2026-12-30', horizon_as_of: '2027-01-01' });
  assert.equal(aligned.as_of, '2026-12-30', '数据锚点不因视界参数移动');
  const hs = Object.fromEntries(aligned.horizons.map((h) => [h.key, h]));
  assert.deepEqual(hs.current_quarter.range, { start: '2027-01-01', end: '2027-03-31' });
  assert.deepEqual(hs.full_year.range, { start: '2027-01-01', end: '2027-12-31' });
  assert.equal(hs.current_quarter.actual_to_date, 0, '2027 Q1 尚无可计入的已发生实收');
  assert.equal(hs.full_year.actual_to_date, 0);
  assert.ok(hs.full_year.baseline.p50 > plainHs.full_year.baseline.p50, '2027 全年预测应远大于 2026 仅剩 1 天的全年预测');

  const bad = await cpsForecastService.getForecast({ as_of: '2026-12-30', horizon_as_of: 'not-a-date' });
  assert.equal(bad.horizons.find((h) => h.key === 'full_year').range.start, '2026-01-01', '非法视界参数回落 asOf');
});

test('P1-7 跨季快照：快照行年份/期间跟随快照日；跨期间告警对比返回 null', async () => {
  await seedDates(range('2026-12-21', 10));
  const orig = dashboardForecastService.getForecast;
  dashboardForecastService.getForecast = async () => ({ indicators: [] });
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T04:00:00Z') }); // 上海 2027-01-01 12:00
  try {
    await ForecastSnapshot.destroy({ where: {}, truncate: true });
    const res = await forecastSnapshotService.takeDailySnapshots('2027-01-01');
    assert.equal(res.errors.length, 0, res.errors.join('; '));
    const row = await ForecastSnapshot.findOne({
      where: { snapshot_date: '2027-01-01', scope_type: 'cps', indicator: CPS_INDICATOR }, raw: true,
    });
    assert.ok(row, '应写入 CPS 快照行');
    assert.equal(row.year, 2027);
    const parsed = JSON.parse(row.horizons_json);
    assert.equal(parsed.as_of, '2026-12-30', '数据锚点仍是最新数据日');
    const hY = parsed.horizons.find((h) => h.key === 'full_year');
    assert.deepEqual(hY.range, { start: '2027-01-01', end: '2027-12-31' });
    assert.equal(row.p50_year, hY.baseline.p50, 'p50_year 是 2027 全年预测，不是 2026 残值');

    // 跨年（2026-12-25 的 2026 全年预测 vs 2027-01-01 的 2027 全年预测）不比较
    const prevSameYear = { indicator: CPS_INDICATOR, year: 2026, snapshot_date: '2026-12-25', model_version: row.model_version, horizons_json: JSON.stringify({ horizons: [] }) };
    assert.equal(computeMetric('p50_year_drop_pct', row, prevSameYear), null, '跨年期间变化不得算作下修');
    const prevSamePeriod = { ...prevSameYear, year: 2027, snapshot_date: '2027-01-05', p50_year: row.p50_year + 100 };
    // 同一年同一季才允许比较
    assert.ok(computeMetric('p50_year_drop_pct', row, prevSamePeriod) !== null);
  } finally {
    test.mock.timers.reset();
    dashboardForecastService.getForecast = orig;
  }
});

test('P1-9 日模型只用末尾连续自然日：中段缺日时截断，data_days 不虚报', async () => {
  const days = range('2026-11-01', 10).filter((d) => d !== '2026-11-03'); // 11-01..02 + 11-04..10
  await seedDates(days);
  const fc = await cpsForecastService.getForecast({ as_of: '2026-11-10' });
  assert.equal(fc.insufficient_data, false);
  assert.equal(fc.data_days, 7, '末尾连续段 11-04..11-10 共 7 天，而不是 9 行');
  assert.equal(fc.window.start, '2026-09-12'); // windowStart 仍是 asOf-59 天（展示口径不变）
  assert.equal(fc.window.end, '2026-11-10');
});

test('P1-9 离散 7 天（跨月稀疏）不再当成连续 7 天放行', async () => {
  const sparse = ['2026-10-01', '2026-10-05', '2026-10-10', '2026-10-15', '2026-10-20', '2026-10-25', '2026-10-30'];
  await seedDates(sparse);
  const fc = await cpsForecastService.getForecast({ as_of: '2026-10-30' });
  assert.equal(fc.insufficient_data, true, '7 个离散日不足连续 7 天，必须报数据不足');
  assert.equal(fc.data_days, 1, '末尾连续段只有 1 天');
  assert.deepEqual(fc.horizons, []);

  // 连续 8 天照常出预测
  await seedDates(range('2026-10-23', 8));
  const ok = await cpsForecastService.getForecast({ as_of: '2026-10-30' });
  assert.equal(ok.insufficient_data, false);
  assert.equal(ok.data_days, 8);
});
