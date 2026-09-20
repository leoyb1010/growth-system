process.env.NODE_ENV = 'test'; process.env.DB_STORAGE = ':memory:';
const test = require('node:test'); const assert = require('node:assert/strict');
const { sequelize, AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoProductBaselineMetric } = require('../src/models');
const { getDashboard } = require('../src/services/asoDashboardService');
let product, keyword, second;
const firstDate = '2026-09-19', lastDate = '2026-09-20';
const daily = () => getDashboard({ date: lastDate, compare_date: firstDate, product_id: product.id });
const range = () => getDashboard({ start_date: firstDate, end_date: lastDate, product_id: product.id });
const metric = (word, date, rank) => AsoDailyKeywordMetric.create({ product_id: product.id, keyword_id: word.id, stat_date: date, current_rank: rank, is_t1: rank === 1, is_t3: rank > 0 && rank <= 3, today_volume: 0, cost_amount: 0 });
test.before(async () => {
  await sequelize.sync({ force: true });
  product = await AsoProduct.create({ code: 'audit_observation', name: 'Synthetic observation app', status: 'active' });
  keyword = await AsoKeyword.create({ product_id: product.id, keyword: 'Synthetic ranked word', status: 'active' });
  second = await AsoKeyword.create({ product_id: product.id, keyword: 'Synthetic unchanged word', status: 'active' });
});
test.beforeEach(async () => { await AsoDailyKeywordMetric.destroy({ where: {}, force: true }); await AsoProductBaselineMetric.destroy({ where: {}, force: true }); });
test.after(() => sequelize.close());
test('missing final-day keyword observations cannot be reported as lost ranks, even with a baseline row', async () => {
  await metric(keyword, firstDate, 2);
  await AsoProductBaselineMetric.create({ product_id: product.id, stat_date: lastDate, overall_rank: 20 });
  const compare = await daily(), result = await range();
  assert.deepEqual(result.keyword_changes.lost_t3, []);
  assert.equal(result.keyword_changes.has_data, false);
  assert.match(result.keyword_changes.reason, /未录入|不足/);
  assert.equal(compare.current.has_keyword_data, false);
  assert.equal(compare.current.overall_rank, 20, 'recorded product-level rank remains available');
  assert.equal(compare.delta.total_volume, null); assert.equal(compare.delta.t3_keywords, null);
});
test('an explicit rank zero is a real lost rank and a zero-volume zero-cost report is still observed', async () => {
  await metric(keyword, firstDate, 2); await metric(keyword, lastDate, 0);
  const compare = await daily(), result = await range();
  assert.equal(compare.current.has_keyword_data, true); assert.equal(compare.current.total_volume, 0);
  assert.equal(compare.current.total_cost, 0); assert.equal(compare.delta.total_volume, 0);
  assert.deepEqual(result.keyword_changes.lost_t3, ['Synthetic ranked word']);
  assert.equal(result.keyword_changes.has_data, true);
  assert.equal(result.trend.at(-1).optimized_keywords, 1);
});
test('partially imported or unrecorded ranks are unknown, not lost; comparable rows still produce real changes', async () => {
  await metric(keyword, firstDate, 2); await metric(second, firstDate, 2); await metric(second, lastDate, 1);
  const result = await range();
  assert.deepEqual(result.keyword_changes.lost_t3, []);
  assert.deepEqual(result.keyword_changes.new_t1, ['Synthetic unchanged word']);
  assert.equal(result.keyword_changes.partial, true);
  await metric(keyword, lastDate, null);
  assert.deepEqual((await range()).keyword_changes.lost_t3, []);
});
test('missing comparison-day observations do not fabricate new entries or daily deltas', async () => {
  await metric(keyword, lastDate, 1);
  const result = await range(), compare = await daily();
  assert.deepEqual(result.keyword_changes.new_t1, []); assert.deepEqual(result.keyword_changes.new_t3, []);
  assert.equal(result.keyword_changes.has_data, false); assert.equal(compare.delta.t1_keywords, null);
});
