/**
 * 附图列表不读图片字节（2026-09-23 v1.101.0）
 * 列表只回元信息，但旧查询整行取出 data_base64：每报最多 80 张 × 单图 5MB，打开一次周报就全读进内存。
 * 断言：列表那条 SELECT 不含 data_base64，返回的元信息与原图地址照旧。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, WeeklyReport, ReportAsset } = require('../src/models');
const { listAssets } = require('../src/controllers/reportAssetController');

test('列表查询不取 data_base64，元信息照旧', async () => {
  await sequelize.sync();
  const report = await WeeklyReport.create({ week_start: '2026-09-14', week_end: '2026-09-20', content_json: {} });
  await ReportAsset.create({ report_id: report.id, section: 'cover', filename: 'a.png', mime_type: 'image/png', byte_size: 3, data_base64: 'QUJD', width: 10, height: 20 });

  const sqls = [];
  const prevLogging = sequelize.options.logging;
  sequelize.options.logging = (sql) => sqls.push(String(sql));
  let body;
  const res = { status() { return this; }, json(b) { body = b; return this; } };
  try {
    await listAssets({ params: { id: String(report.id) }, deptFilter: null, user: { id: 1 } }, res);
  } finally {
    sequelize.options.logging = prevLogging;
  }

  const listSql = sqls.filter((s) => /FROM `report_assets`/.test(s));
  assert.ok(listSql.length >= 1, `应有一条附图查询：${sqls.join('\n')}`);
  for (const s of listSql) assert.ok(!/data_base64/.test(s), `列表查询不应取 data_base64：${s}`);

  assert.equal(body.code, 0);
  assert.equal(body.data.length, 1);
  const a = body.data[0];
  assert.equal(a.filename, 'a.png');
  assert.equal(a.width, 10);
  assert.equal(a.url, `/api/weekly-reports/${report.id}/assets/${a.id}/raw`);
  assert.ok(!('data_base64' in a));
});
