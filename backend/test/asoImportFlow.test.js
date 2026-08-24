const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const { sequelize, AsoProduct, AsoKeyword, AsoDailyKeywordMetric } = require('../src/models');
const service = require('../src/services/asoImportService');

let dir;
let product;

test.before(async () => {
  await sequelize.sync({ force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aso-import-flow-'));
  product = await AsoProduct.create({ code: 'dict', name: '词典', status: 'active' });
  await AsoKeyword.create({ product_id: product.id, keyword: '翻译', status: 'active' });
});

test.after(async () => {
  if (dir && fs.existsSync(dir)) {
    for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
    fs.rmdirSync(dir);
  }
  await sequelize.close();
});

function csv(name, rows) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, ['日期,产品,关键词,今日排名,实际完成量级,消耗金额', ...rows].join('\n'));
  return file;
}

test('ASO 导入预检不得写数据库，确认后才单事务提交', async () => {
  const file = csv('valid.csv', ['2026-08-23,词典,翻译,3,100,20']);
  const preview = await service.previewDailyMetrics(file, { default_product_id: product.id });
  assert.equal(preview.can_commit, true);
  assert.equal(preview.create, 1);
  assert.equal(await AsoDailyKeywordMetric.count(), 0, '预检阶段数据库必须零变化');

  const result = await service.importDailyMetrics(file, { default_product_id: product.id, uploader_id: 1, uploader_name: 'tester' });
  assert.equal(result.success, 1);
  assert.equal(await AsoDailyKeywordMetric.count(), 1);
});

test('ASO 分段模板的重复表头与无数据分隔行应安全跳过，不得锁死整批提交', async () => {
  const file = csv('sectioned.csv', [
    '2026-08-25,词典,结构行测试,8,60,5',
    '2026-08-25,词典,,,,',
    '日期,产品,关键词,今日排名,实际完成量级,消耗金额',
  ]);

  const preview = await service.previewDailyMetrics(file, { default_product_id: product.id });
  assert.equal(preview.can_commit, true, '结构行不能把「确认并原子提交」锁灰');
  assert.equal(preview.create, 1);
  assert.equal(preview.skip, 2);
  assert.equal(preview.ignored_count, 2);
  assert.deepEqual(preview.errors, []);

  const result = await service.importDailyMetrics(file, {
    default_product_id: product.id,
    uploader_id: 1,
    uploader_name: 'tester',
  });
  assert.equal(result.success, 1);
  assert.equal(result.skip, 2);
  assert.deepEqual(result.errors, []);
  assert.equal(await AsoDailyKeywordMetric.count({ where: { stat_date: '2026-08-25' } }), 1);
});

test('ASO 真实数据行缺关键词仍必须阻断', async () => {
  const file = csv('missing-keyword.csv', ['2026-08-26,词典,,8,60,5']);
  const preview = await service.previewDailyMetrics(file, { default_product_id: product.id });
  assert.equal(preview.can_commit, false);
  assert.equal(preview.ignored_count, 0);
  assert.match(preview.errors[0], /缺少关键词/);
});

test('ASO 带合计数值的汇总行可跳过，普通关键词不得被误吞', async () => {
  const file = csv('summary.csv', [
    '2026-08-27,词典,普通关键词,8,60,5',
    '2026-08-27,词典,总计,8,60,5',
  ]);
  const preview = await service.previewDailyMetrics(file, { default_product_id: product.id });
  assert.equal(preview.can_commit, true);
  assert.equal(preview.create, 1);
  assert.equal(preview.ignored_count, 1);
  assert.deepEqual(preview.errors, []);
});

test('ASO 导入任一行失败时整批回滚', async () => {
  const beforeMetrics = await AsoDailyKeywordMetric.count();
  const beforeKeywords = await AsoKeyword.count();
  const file = csv('invalid.csv', [
    '2026-08-24,词典,新关键词,5,80,10',
    'not-a-date,词典,另一关键词,6,70,8',
  ]);
  await assert.rejects(
    () => service.importDailyMetrics(file, { default_product_id: product.id, uploader_id: 1, uploader_name: 'tester' }),
    /导入已取消/
  );
  assert.equal(await AsoDailyKeywordMetric.count(), beforeMetrics, '失败批次不得留下部分日报');
  assert.equal(await AsoKeyword.count(), beforeKeywords, '失败批次不得留下自动创建的关键词');
});
