process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sequelize, User, Department, CpsChannel, CpsProduct, CpsDailyMetric, CpsDailyMetricSnapshot } = require('../src/models');
const { authenticate, injectAccessContext, requirePermission, applyDataScope } = require('../src/middleware/auth');
const { generateToken } = require('../src/utils/jwt');
const controller = require('../src/controllers/cpsController');
const service = require('../src/services/cpsImportService');
let dir, own, other, enabled, ordinary, sequence = 0;
function response() { return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } }; }
async function context(user) {
  const req = { path: '/cps/channel-import', headers: { authorization: `Bearer ${generateToken({ id: user.id, cps_import_create_product: true })}` } };
  const res = response();
  let next = false;
  await authenticate(req, res, () => { next = true; }); assert.ok(next, JSON.stringify(res.body));
  await injectAccessContext(req, res, () => {});
  requirePermission('cps.channel_upload')(req, res, () => {});
  applyDataScope('cps_metric')(req, res, () => {});
  return { req, res };
}
async function upload(user, rows, header = '日期,SKU,产品名称,新签数', extra = {}) {
  const { req, res } = await context(user);
  const file = path.join(dir, `${++sequence}.csv`);
  fs.writeFileSync(file, [header, ...rows].join('\n'));
  req.file = { path: file }; req.body = extra;
  await controller.importMetrics(req, res);
  assert.equal(res.body.code, 0, JSON.stringify(res.body));
  return res.body.data;
}
test.before(async () => {
  await sequelize.sync({ force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-import-product-permission-'));
  const dept = await Department.create({ name: 'test' });
  own = await CpsChannel.create({ code: 'own', name: 'own' });
  other = await CpsChannel.create({ code: 'other', name: 'other' });
  const attrs = { role: 'cps_channel_user', dept_id: dept.id, cps_channel_id: own.id, status: 'active', must_change_password: false, password_hash: 'synthetic' };
  enabled = await User.create({ ...attrs, username: 'enabled', name: 'enabled', cps_import_create_product: true });
  ordinary = await User.create({ ...attrs, username: 'ordinary', name: 'ordinary' });
});
test.after(async () => { await sequelize.close(); fs.rmSync(dir, { recursive: true, force: true }); });
test.beforeEach(async () => {
  await enabled.update({ cps_import_create_product: true, cps_product_ids: null });
  await CpsDailyMetricSnapshot.destroy({ where: {} });
  await CpsDailyMetric.destroy({ where: {}, force: true });
  await CpsProduct.destroy({ where: {} });
});
test('explicit account grant creates an unknown SKU, locks channel and reuses it on re-import', async () => {
  const rows = ['2026-10-20,sku-a,新产品49.8,3'];
  const result = await upload(enabled, rows, undefined, { forced_channel_id: other.id, source: 'admin_excel_import' });
  assert.equal(result.success, 1, result.errors.join('|'));
  assert.equal(result.created_products.length, 1); assert.equal(result.created_channels.length, 0);
  const product = await CpsProduct.findOne({ where: { code: 'sku-a' } });
  assert.equal(product.name, '新产品49.8'); assert.equal(Number(product.unit_price), 49.8);
  const metric = await CpsDailyMetric.findOne();
  assert.equal(metric.channel_id, own.id); assert.equal(metric.source, 'channel_excel_import');
  const repeated = await upload(enabled, rows);
  assert.equal(repeated.success, 1); assert.equal(repeated.created_products.length, 0);
  assert.equal(await CpsProduct.count(), 1); assert.equal(await CpsDailyMetric.count(), 1);
  assert.equal(await CpsChannel.count(), 2);
});
test('SKU-only and product-name-only files can create and import the missing product', async () => {
  let result = await upload(enabled, ['2026-10-20,SKU-B,2'], '日期,SKU,新签数');
  assert.equal(result.success, 1, result.errors.join('|'));
  assert.equal((await CpsProduct.findOne({ where: { code: 'sku-b' } })).name, 'sku-b');
  result = await upload(enabled, ['2026-10-20,名称产品19.9,2'], '日期,产品名称,新签数');
  assert.equal(result.success, 1, result.errors.join('|'));
  assert.equal(result.created_products.length, 1);
});
test('ordinary channels cannot self-grant through JWT claims or multipart fields', async () => {
  const { req } = await context(ordinary);
  assert.equal(req.user.cps_import_create_product, false);
  assert.ok(!req.access.permissions.includes('cps.import_create_product'));
  const result = await upload(ordinary, ['2026-10-20,sku-evil,未授权产品,3'], undefined,
    { can_create_products: true, cps_import_create_product: true, auto_create_dim: 'true', can_admin_dim: true });
  assert.equal(result.success, 0); assert.match(result.errors.join('|'), /未知产品/);
  assert.equal(await CpsProduct.count(), 0);
});
test('product allowlist overrides auto-create permission, and revocation applies on the next request', async () => {
  const allowed = await CpsProduct.create({ code: 'allowed', name: 'allowed' });
  await enabled.update({ cps_product_ids: JSON.stringify([allowed.id]) });
  let result = await upload(enabled, ['2026-10-20,new-sku,白名单外产品,3']);
  assert.equal(result.success, 0); assert.equal(await CpsProduct.count(), 1);
  await enabled.update({ cps_product_ids: null, cps_import_create_product: false });
  result = await upload(enabled, ['2026-10-20,new-sku,已撤权产品,3']);
  assert.equal(result.success, 0); assert.equal(await CpsProduct.count(), 1);
});
test('product creation does not grant dictionary pricing or renewal-cohort permissions', async () => {
  const product = await CpsProduct.create({ code: 'priced', name: 'priced', unit_price: 49.8 });
  const result = await upload(enabled, ['2026-10-20,priced,priced,2,999'], '日期,SKU,产品名称,新签数,单价');
  assert.equal(result.success, 1); assert.equal(Number((await CpsProduct.findByPk(product.id)).unit_price), 49.8);
  assert.equal(Number((await CpsDailyMetric.findOne()).unit_price), 49.8);
  const { req } = await context(enabled);
  assert.ok(!req.access.permissions.includes('cps.admin'));
  const cohort = await upload(enabled, ['2026-10-20,new-cohort,队列产品,1'], '日期,SKU,产品名称,期数');
  assert.equal(cohort.success, 0); assert.equal(cohort.created_products.length, 0);
});
test('invalid dates and inactive SKUs do not create or import products', async () => {
  const invalid = await upload(enabled, ['bad-date,new-bad,错误日期产品,3']);
  assert.equal(invalid.success, 0); assert.equal(invalid.created_products.length, 0);
  await CpsProduct.create({ code: 'disabled', name: 'disabled', status: 'inactive' });
  const inactive = await upload(enabled, ['2026-10-20,disabled,disabled,3']);
  assert.equal(inactive.success, 0); assert.equal(inactive.created_products.length, 0);
  assert.equal(await CpsProduct.count(), 1);
});
