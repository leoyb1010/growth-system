/**
 * CPS 导入的行日期必须来自表格本身（2026-09-04 M2，与 ASO 2026-09-02 同一条守卫）
 * ------------------------------------------------------------------
 * 旧实现三处兜底都在静默改日子：取不到 → 今天 / 首行日期；「9.1」→ 2001-09-01；
 * 「总计」→ 'Invalid date' 直接落库。日期是日报行的身份，猜错了就是把数据写到别的日子。
 * 锁死：行日期取不到或解析不出 → 该行报错跳过；落库前必须是 YYYY-MM-DD。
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
const { formatDate, STRICT_DATE_RE } = service.__private;
const { todayString } = require('../src/utils/businessDate');

let dir; let channel; let product;

test.before(async () => {
  await sequelize.sync({ force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-import-date-'));
  channel = await CpsChannel.create({ code: 'ch_a', name: '山东谷本', status: 'active' });
  product = await CpsProduct.create({ code: 'pr_a', name: '连包产品A', unit_price: 49.9, status: 'active' });
});
test.after(async () => {
  if (dir && fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, f));
    fs.rmdirSync(dir);
  }
  await sequelize.close();
});
test.beforeEach(async () => { await CpsDailyMetric.destroy({ where: {}, force: true }); });

function csv(name, header, rows) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, [header, ...rows].join('\n'));
  return file;
}
const admin = { can_admin_dim: true, auto_create_dim: false, uploader_id: 1, uploader_name: 't' };

test('M2 formatDate 严格解析：带年月日的常见写法都认，没年份 / 只有年月 / 日历非法 一律拒绝', () => {
  for (const v of ['2026-09-01', '2026/9/1', '2026.9.1', '2026年9月1日', '20260901', '2026-09-01 10:00:00', '2026-09-01T00:00:00.000Z']) {
    assert.equal(formatDate(v), '2026-09-01', `应解析 ${v}`);
  }
  assert.equal(formatDate(new Date('2026-09-01T02:00:00Z')), '2026-09-01');
  assert.match(formatDate(46000), STRICT_DATE_RE, 'Excel 序列号仍然认');
  for (const v of ['9.1', '9/1', '9月1日', '2026-09', '2026年9月', '2026-02-30', '2026-13-01', '总计', 'Invalid date', '', null, undefined, 12]) {
    assert.equal(formatDate(v), '', `不该解析 ${JSON.stringify(v)}`);
  }
});

test('M2 「9.1」这类无年份日期：整行报错，不得落成 2001-09-01 / 今天 / Invalid date', async () => {
  const file = csv('bad-date.csv', '日期,渠道名称,产品名称,新签数', ['9.1,山东谷本,连包产品A,3', '总计,山东谷本,连包产品A,3']);
  const res = await service.importFromExcel(file, admin);
  assert.equal(res.success, 0);
  assert.equal(res.skip, 2);
  assert.equal(res.error, 1);
  assert.match(res.errors.join('|'), /日期无法识别\(9\.1\)/);
  assert.match(res.errors.join('|'), /日期无法识别\(总计\)/);
  assert.equal(await CpsDailyMetric.count({ paranoid: false }), 0, '一行都不该落库');
});

test('M2 没有日期列且上传未指定日期：整行报错，不兜底成今天', async () => {
  const file = csv('no-date.csv', '渠道名称,产品名称,新签数', ['山东谷本,连包产品A,3']);
  const res = await service.importFromExcel(file, admin);
  assert.equal(res.success, 0);
  assert.match(res.errors.join('|'), /没找到日期列/);
  assert.equal(await CpsDailyMetric.count({ where: { stat_date: todayString() }, paranoid: false }), 0);
});

test('M2 上传时显式指定的日期可作为无日期列的兜底（那是人给的），但它自己也得合法', async () => {
  const file = csv('opt-date.csv', '渠道名称,产品名称,新签数', ['山东谷本,连包产品A,3']);
  const ok = await service.importFromExcel(file, { ...admin, stat_date: '2026/8/1' });
  assert.equal(ok.success, 1, ok.errors.join('|'));
  assert.deepEqual(ok.affected_dates, ['2026-08-01']);

  const bad = await service.importFromExcel(file, { ...admin, stat_date: '9.1' });
  assert.equal(bad.success, 0);
  assert.equal(bad.error, 1);
  assert.match(bad.errors.join('|'), /上传指定的日期无法识别/);
});

test('M2 首行日期不再是全表兜底：第二行留空日期要单独报错，而不是静默继承首行', async () => {
  const file = csv('first-row.csv', '日期,渠道名称,产品名称,新签数', ['2026-08-02,山东谷本,连包产品A,3', ',山东谷本,连包产品A,4']);
  const res = await service.importFromExcel(file, admin);
  assert.equal(res.success, 1);
  assert.equal(res.skip, 1);
  assert.match(res.errors.join('|'), /没找到日期列/);
  const rows = await CpsDailyMetric.findAll({ raw: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].stat_date, '2026-08-02');
  assert.equal(rows[0].new_sign_count, 3, '第二行不得覆盖到首行的日期上');
});

test('M2 表头带反引号 / 括号注释仍能取到日期，且落库值严格是 YYYY-MM-DD', async () => {
  const file = csv('header.csv', '日期`,渠道名称,产品名称,新签数', ['2026年8月3日,山东谷本,连包产品A,2']);
  const res = await service.importFromExcel(file, admin);
  assert.equal(res.success, 1, res.errors.join('|'));
  const row = await CpsDailyMetric.findOne({ raw: true });
  assert.equal(row.stat_date, '2026-08-03');
  assert.match(String(row.stat_date), STRICT_DATE_RE);
});
