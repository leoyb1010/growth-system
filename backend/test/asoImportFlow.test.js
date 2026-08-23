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
