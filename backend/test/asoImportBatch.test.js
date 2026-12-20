/**
 * 审计 R4 新#3：ASO 日报导入不再逐行 N+1。
 * 50 行首次导入 SQL 预算 < 3 条/行（优化前 5.0 条/行）；再次导入（全部更新 + 快照）同样 < 4 条/行。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { sequelize, AsoProduct, AsoKeyword, AsoDailyKeywordMetric } = require('../src/models');
const svc = require('../src/services/asoImportService');
const { xlsx } = require('../src/utils/safeExcel');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'aso-batch-'));
test.after(async () => { fs.rmSync(TMP, { recursive: true, force: true }); await sequelize.close(); });

async function makeFile(count) {
  const HEAD = ['日期', '产品', '关键词', '今日排名', '昨日排名', '今日量级', '消耗金额'];
  const DATA = Array.from({ length: count }, (_, i) => ['2026-12-01', `产品${(i % 2) + 1}`, `词${i}`, (i % 50) + 1, (i % 50) + 2, 1000 + i, 12.5]);
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([HEAD, ...DATA]), '日报');
  const file = path.join(TMP, `batch-${count}-${Date.now()}-${Math.random()}.xlsx`);
  await xlsx.writeFile(wb, file);
  return file;
}

async function measure(fn) {
  const sqls = [];
  const prevL = sequelize.options.logging;
  const prevQ = { ...(sequelize.options.query || {}) };
  const logger = (sql) => { if (typeof sql === 'string') sqls.push(sql); };
  sequelize.options.logging = logger;
  sequelize.options.query = { ...prevQ, logging: logger };
  try { return { result: await fn(), sqls }; } finally {
    sequelize.options.logging = prevL;
    sequelize.options.query = prevQ;
  }
}

test('50 行 ASO 日报导入：首次/再次导入 SQL 均为常数级/行，且数据完整落库', async () => {
  await sequelize.sync({ force: true });
  await AsoProduct.bulkCreate([
    { id: 1, code: 'p1', name: '产品1', status: 'active' },
    { id: 2, code: 'p2', name: '产品2', status: 'active' },
  ]);
  await AsoKeyword.bulkCreate(Array.from({ length: 50 }, (_, k) => ({
    product_id: (k % 2) + 1, keyword: `词${k}`, status: 'active',
  })));
  const file = await makeFile(50);
  const ROWS = 50;

  const first = await measure(() => svc.importDailyMetrics(file, { uploader_id: 1, uploader_name: '测试' }));
  assert.equal(first.result.success, ROWS);
  assert.equal(first.result.skip, 0);
  assert.equal(await AsoDailyKeywordMetric.count(), ROWS);
  assert.ok(first.sqls.length < ROWS * 3, `首次导入 SQL ${first.sqls.length} 条，应 < ${ROWS * 3}`);

  const second = await measure(() => svc.importDailyMetrics(file, { uploader_id: 1, uploader_name: '测试' }));
  assert.equal(second.result.success, ROWS);
  assert.equal(await AsoDailyKeywordMetric.count(), ROWS, '再次导入是更新而非重复新增');
  assert.ok(second.sqls.length < ROWS * 4, `再次导入 SQL ${second.sqls.length} 条，应 < ${ROWS * 4}`);
  const kw0 = await AsoKeyword.findOne({ where: { product_id: 1, keyword: '词0' }, raw: true });
  const row = await AsoDailyKeywordMetric.findOne({ where: { product_id: 1, keyword_id: kw0.id }, raw: true });
  assert.ok(row && row.version >= 2, '再次导入版本号递增');
});
