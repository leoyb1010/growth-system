process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.AUDIT_MODE = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const excel = require('../src/utils/safeExcel');
let rows = [];
excel.readWorkbook = async () => ({ SheetNames: ['S'], Sheets: { S: {} } });
excel.sheetToJson = () => rows;
const m = require('../src/models');
const aso = require('../src/services/asoImportService');
const cps = require('../src/controllers/cpsController');
const response = () => ({ statusCode: 200, status(n) { this.statusCode = n; return this; }, json(body) { this.body = body; return this; } });
const req = (body, id) => ({ body, params: { id }, user: { id: 0, username: 'review' }, access: { role: 'super_admin', dataScopeType: 'all' }, dataScope: { type: 'all', where: {} } });
test.before(async () => {
  for (const name of ['AsoProduct', 'AsoKeyword', 'AsoDailyKeywordMetric', 'AsoSnapshot', 'AsoImportLog', 'CpsChannel', 'CpsProduct', 'CpsDailyMetric', 'CpsDailyMetricSnapshot']) await m[name].sync({ force: true });
});
test.after(() => m.sequelize.close());
test('ASO preview and commit resolve the same product for new names and code-only rows', async () => {
  const a = await m.AsoProduct.create({ name: 'Default A', code: 'a' });
  await m.AsoProduct.create({ name: 'Code B', code: 'b' });
  for (const [day, fields, expected] of [['2026-09-01', { 产品: 'New C' }, 'New C'], ['2026-09-02', { 产品编码: 'b' }, 'Code B']]) {
    rows = [{ 日期: day, ...fields, 关键词: 'sample', 今日排名: 5 }];
    const opts = { default_product_id: a.id, uploader_id: 0, uploader_name: 'review' };
    const preview = await aso.previewDailyMetrics('synthetic', opts);
    assert.equal(preview.sample[0].product, expected);
    await aso.importDailyMetrics('synthetic', opts);
    const saved = await m.AsoDailyKeywordMetric.findOne({ where: { stat_date: day } });
    assert.equal((await m.AsoProduct.findByPk(saved.product_id)).name, expected);
  }
});
test('ASO annotated metric headers cannot turn invalid data into ignored separator rows', async () => {
  rows = [{ 日期: '2026-09-03', 产品: 'Default A', 关键词: 'valid', 今日排名: 5 }, { 日期: '2026-09-03', 产品: 'Default A', 关键词: '', '今日排名（名）': 6 }];
  const preview = await aso.previewDailyMetrics('synthetic');
  assert.equal(preview.can_commit, false);
  assert.match(preview.errors.join(' '), /缺少关键词/);
});
test('CPS stale forms are rejected; unchanged inputs preserve raw amounts; identity edits fail explicitly', async () => {
  const ch = await m.CpsChannel.create({ name: 'Review channel', code: 'review' });
  const p = await m.CpsProduct.create({ name: 'Review product', code: 'review', unit_price: 10 });
  const base = { stat_date: '2026-09-01', channel_id: ch.id, product_id: p.id, new_sign_count: 10, unit_price: 10 };
  const initial = response(); await cps.upsertMetric(req({ ...base, actual_amount: 95 }), initial);
  const id = initial.body.data.id;
  const remark = response(); await cps.updateMetric(req({ ...base, version: 1, remark: 'only remark' }, id), remark);
  assert.equal(remark.body.code, 0);
  assert.equal(remark.body.data.actual_amount, 95);
  const stale = response(); await cps.updateMetric(req({ ...base, version: 1 }, id), stale);
  assert.equal(stale.statusCode, 409);
  const date = response(); await cps.updateMetric(req({ ...base, version: 2, stat_date: '2026-09-03' }, id), date);
  assert.equal(date.statusCode, 400);
  const missing = response(); await cps.updateMetric(req(base, id), missing);
  assert.equal(missing.statusCode, 400);
  const changed = response(); await cps.updateMetric(req({ ...base, version: 2, new_sign_count: 20 }, id), changed);
  assert.equal(changed.body.data.actual_amount, 200);
  assert.equal(await m.CpsDailyMetricSnapshot.count({ where: { metric_id: id } }), 2);
});
