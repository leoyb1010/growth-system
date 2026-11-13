process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Department, Kpi, CpsChannel, CpsProduct, CpsDailyMetric } = require('../src/models');
const service = require('../src/services/cpsDashboardService');
const controller = require('../src/controllers/cpsController');
const { yesterdayString } = require('../src/utils/businessDate');
let channel; let other; let product; let forbiddenProduct;
test.before(async () => {
  await sequelize.sync({ force: true });
  channel = await CpsChannel.create({ code: 'home-a', name: '契约渠道A' });
  other = await CpsChannel.create({ code: 'home-b', name: '契约渠道B' });
  product = await CpsProduct.create({ code: 'home-p', name: '契约产品', unit_price: 999 });
  forbiddenProduct = await CpsProduct.create({ code: 'home-x', name: '未授权产品', unit_price: 999 });
  const row = (date, ch, pr, zero = false) => ({ stat_date: date, channel_id: ch, product_id: pr, unit_price: 999,
    new_sign_count: zero ? 0 : 3, renewal_count: zero ? 0 : 4, after_sale_refund_count: zero ? 0 : 1,
    new_sign_amount: zero ? 0 : 12.34, renewal_amount: zero ? 0 : 23.45, actual_count: zero ? 0 : 6, actual_amount: zero ? 0 : 30.12 });
  await CpsDailyMetric.bulkCreate([
    row('2026-01-01', channel.id, product.id), row('2026-01-03', channel.id, product.id, true),
    row('2026-01-01', other.id, product.id), row('2026-01-01', channel.id, forbiddenProduct.id),
    row(yesterdayString(), channel.id, product.id),
  ]);
});
test.after(async () => sequelize.close());
const query = () => ({ start_date: '2026-01-01', end_date: '2026-01-03', channel_ids: String(channel.id), product_ids: String(product.id) });
test('home contract sums persisted signing amounts, keeps yesterday fixed, and distinguishes missing from recorded zero', async () => {
  const data = await service.getDashboard(query());
  assert.equal(data.period.new_sign_amount, 12.34);
  assert.equal(data.period.renewal_amount, 23.45);
  assert.equal(data.period.actual_amount, 30.12);
  assert.equal(data.period.recorded_rows, 2);
  assert.deepEqual(data.trend.map(d => d.date), ['2026-01-01', '2026-01-03']);
  assert.equal(data.trend[0].new_sign_amount + data.trend[0].renewal_amount, 35.79);
  assert.equal(data.trend[0].after_sale_refund, 1);
  assert.equal(data.trend[1].recorded_rows, 1);
  assert.equal(data.daily.new_sign_amount, 12.34);
  assert.equal(data.daily.recorded_rows, 1);
});
test('home amounts remain recursively masked and channel/product scope applies to period, yesterday and trend', async () => {
  const res = { status() { return this; }, json(body) { this.body = body; return this; } };
  await controller.getDashboard({ query: { ...query(), channel_ids: String(other.id), product_ids: String(forbiddenProduct.id) }, dataScope: { type: 'cps_channel', countOnly: true, where: { channel_id: channel.id, product_id: product.id } }, access: { cpsCountOnly: true } }, res);
  assert.equal(res.body.code, 0);
  const data = res.body.data;
  assert.equal(data.period.new_sign, 3);
  assert.equal(data.daily.renewal, 4);
  assert.equal(data.period.recorded_rows, 2);
  const visit = value => { if (!value || typeof value !== 'object') return; for (const [key, child] of Object.entries(value)) { assert.ok(!/(amount|price|revenue|gmv)/i.test(key), key); visit(child); } };
  visit(data);
});

test('department presence metadata distinguishes recorded zero profit from absent profit without frontend member lists', async () => {
 const a = await Department.create({ name: '存在零利润的部门', type: 'team' });
 const b = await Department.create({ name: '未承担利润的部门', type: 'team' });
 await Kpi.bulkCreate([{dept_id:a.id,year:2026,quarter:'Q1',indicator_name:'净利润',actual:0,target:0},{dept_id:a.id,year:2026,quarter:'Q1',indicator_name:'GMV',actual:0,target:100}]);
 const res = {status(){return this;},json(body){this.body=body;return this;}};
 await require('../src/controllers/dashboardController').getDashboard({query:{year:2026,quarter:'Q1'},dataScope:{type:'all',where:{}},user:{id:1}},res);
 assert.equal(res.body.code,0);
 const rows=res.body.data.kpi_cards.dept_cards;
 assert.equal(rows.find(d=>d.dept_id===a.id).has_profit_data,true);
 assert.equal(rows.find(d=>d.dept_id===a.id).profit_actual,0);
 assert.equal(rows.find(d=>d.dept_id===b.id).has_profit_data,false);
 assert.equal(typeof rows.find(d=>d.dept_id===a.id).gmv_in_total,'boolean');
});
