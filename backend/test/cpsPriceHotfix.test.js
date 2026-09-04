/**
 * CPS 产品单价热修（2026-09-04）
 * ------------------------------------------------------------------
 * 生产实证：导入自动建的产品单价默认 0，字典没人补；v1.91.0 把渠道导入改成
 * 「一律以字典单价为准」后，9/2 起渠道上报的行 unit_price 全是 0。
 * 三条要求：① 字典缺价时按文件单价 / 名称推断兜底并回显提醒；② 自动建产品时单价按名称推断；
 * ③ 迁移 013 把字典 0 价产品与已落库的 0 价行回填，并补建缺失产品。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { sequelize, CpsChannel, CpsProduct, CpsDailyMetric } = require('../src/models');
const service = require('../src/services/cpsImportService');
const { priceFromName, resolveUnitPrice } = require('../src/utils/cpsPrice');
const { runMigrations } = require('../src/migrations/run');

let dir; let channel; let zeroProduct; let pricedProduct;

test.before(async () => {
  await sequelize.sync({ force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-price-'));
  channel = await CpsChannel.create({ code: 'ch_guben', name: '山东谷本', status: 'active' });
  zeroProduct = await CpsProduct.create({ code: 'echo4987', name: '新号-Echo学习会员-实用英语篇49.87', unit_price: 0, status: 'active' });
  pricedProduct = await CpsProduct.create({ code: 'echo498', name: 'echo49.8', unit_price: 49.8, status: 'active' });
});

test.after(async () => {
  if (dir && fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  }
  await sequelize.close();
});

function csv(name, header, rows) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, [header, ...rows].join('\n'));
  return file;
}

test('名称末尾的价格能被推断；0元产品与无价格名称不推断', () => {
  assert.equal(priceFromName('echo49.8'), 49.8);
  assert.equal(priceFromName('新号-Echo学习会员-实用英语篇49.87'), 49.87);
  assert.equal(priceFromName('echo学习会员银发口语49.88'), 49.88);
  assert.equal(priceFromName('新商号-Echo三合一英语49.8'), 49.8);
  assert.equal(priceFromName('词典学习会员 34.9元'), 34.9);
  assert.equal(priceFromName('0元词典学习会员49.9'), null);
  assert.equal(priceFromName('Echo三合一'), null);
  assert.equal(priceFromName(''), null);
});

test('单价取值：有定价权先用给的价；无定价权字典优先，字典为 0 才用给的价或名称', () => {
  assert.deepEqual(resolveUnitPrice({ dictPrice: 49.8, givenPrice: 60, name: 'x', canOverride: true }), { price: 60, source: 'given' });
  assert.deepEqual(resolveUnitPrice({ dictPrice: 49.8, givenPrice: 60, name: 'x', canOverride: false }), { price: 49.8, source: 'dict' });
  assert.deepEqual(resolveUnitPrice({ dictPrice: 0, givenPrice: 60, name: 'x49.9', canOverride: false }), { price: 60, source: 'given_fallback' });
  assert.deepEqual(resolveUnitPrice({ dictPrice: 0, givenPrice: 0, name: 'x49.9', canOverride: false }), { price: 49.9, source: 'name' });
  assert.deepEqual(resolveUnitPrice({ dictPrice: 0, givenPrice: 0, name: 'x', canOverride: false }), { price: 0, source: 'none' });
  // 表单填 0 = 没给
  assert.deepEqual(resolveUnitPrice({ dictPrice: 49.8, givenPrice: 0, name: 'x', canOverride: true }), { price: 49.8, source: 'dict' });
});

test('渠道导入：字典单价 0 时按名称推断，计数列表头带反引号也能读到，并回显单价提醒', async () => {
  const file = csv('channel.csv', '日期,产品名称,新签数,续费数`,售后退款数', ['2026-09-02,新号-Echo学习会员-实用英语篇49.87,10,5,1']);
  const res = await service.importFromExcel(file, { can_admin_dim: false, source: 'channel_excel_import', forced_channel_id: channel.id, uploader_id: 7, uploader_name: '谷本' });
  assert.equal(res.success, 1, JSON.stringify(res.errors));
  const row = await CpsDailyMetric.findOne({ where: { stat_date: '2026-09-02', product_id: zeroProduct.id }, raw: true });
  assert.equal(Number(row.unit_price), 49.87);
  assert.equal(Number(row.renewal_count), 5, '「续费数`」应归一化匹配到续费数');
  assert.equal(Number(row.new_sign_amount), Number((10 * 49.87).toFixed(2)));
  assert.equal(Number(row.actual_amount), Number(((10 + 5 - 1) * 49.87).toFixed(2)));
  assert.equal(res.price_notes.length, 1);
  assert.match(res.price_notes[0], /字典单价为 0/);
  assert.match(res.price_notes[0], /49\.87/);
});

test('渠道导入：字典有价时文件里的单价不能覆盖（定价权仍在管理员）', async () => {
  const file = csv('channel2.csv', '日期,产品名称,单价,新签数', ['2026-09-02,echo49.8,999,2']);
  const res = await service.importFromExcel(file, { can_admin_dim: false, source: 'channel_excel_import', forced_channel_id: channel.id });
  assert.equal(res.success, 1, JSON.stringify(res.errors));
  const row = await CpsDailyMetric.findOne({ where: { stat_date: '2026-09-02', product_id: pricedProduct.id }, raw: true });
  assert.equal(Number(row.unit_price), 49.8);
  assert.equal(res.price_notes.length, 0);
});

test('管理员导入：未知产品自动建档时单价按名称推断，不再是 0', async () => {
  const file = csv('admin.csv', '日期,渠道名称,产品名称,新签数', ['2026-09-03,山东谷本,新商号-Echo三合一英语49.8,3']);
  const res = await service.importFromExcel(file, { can_admin_dim: true, auto_create_dim: true });
  assert.equal(res.success, 1, JSON.stringify(res.errors));
  const created = await CpsProduct.findOne({ where: { name: '新商号-Echo三合一英语49.8' }, raw: true });
  assert.ok(created, '产品应被自动建档');
  assert.equal(Number(created.unit_price), 49.8);
  assert.equal(res.price_notes.length, 0, '有价了就不该再提醒');
});

test('迁移 013：回填 0 价产品与 0 价行的 unit_price，不动金额列；缺失产品补建且幂等', async () => {
  const bare = await CpsProduct.create({ code: 'echo4988', name: 'echo学习会员银发口语49.88', unit_price: 0, status: 'active' });
  const free = await CpsProduct.create({ code: 'free499', name: '0元词典学习会员49.9', unit_price: 0, status: 'active' });
  await CpsDailyMetric.create({ stat_date: '2026-09-02', channel_id: channel.id, product_id: bare.id, unit_price: 0, renewal_count: 595, renewal_amount: 29678.6, effective_amount: 28780.76, actual_amount: 24191.8, source: 'channel_excel_import', status: 'confirmed', version: 1 });
  // 上一个用例已把「新商号-Echo三合一英语49.8」自动建档：迁移不得再建第二个

  await runMigrations(sequelize);
  await runMigrations(sequelize);   // 幂等：第二次不该报错也不该重复建

  const bareAfter = await CpsProduct.findByPk(bare.id, { raw: true });
  assert.equal(Number(bareAfter.unit_price), 49.88);
  const freeAfter = await CpsProduct.findByPk(free.id, { raw: true });
  assert.equal(Number(freeAfter.unit_price), 0, '0元产品不回填');
  const row = await CpsDailyMetric.findOne({ where: { product_id: bare.id }, raw: true });
  assert.equal(Number(row.unit_price), 49.88);
  assert.equal(Number(row.renewal_amount), 29678.6, '金额列不动');
  assert.equal(Number(row.actual_amount), 24191.8, '金额列不动');
  const wanted = await CpsProduct.findAll({ where: { name: '新商号-Echo三合一英语49.8' }, raw: true });
  assert.equal(wanted.length, 1, '补建一次且只一次');
  assert.equal(Number(wanted[0].unit_price), 49.8);
});
