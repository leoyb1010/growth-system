/**
 * 审计 R4 P0-4：ASO 日报预检与提交必须共用严格校验。
 *
 * 修复前（repro/aso-preflight-db.js）：
 *  · 「1,234」「bad」「q」全部通过预检，提交后 today_volume/cost_amount 被静默写成 0；
 *  · 「2026-02-30」过 YYYY-MM-DD 正则，落库 stat_date='Invalid date'；
 *  · 同文件重复行一条新增一条更新，提交报 success=3 而实际落库 2 行。
 *
 * 现在：预检校验数值格式 / 真实日历日期 / 同文件重复行；提交阶段同样校验并整批回滚；
 * 无错时 success 计数与实际落库行数一致。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const { sequelize, AsoProduct, AsoKeyword, AsoDailyKeywordMetric, AsoSnapshot } = require('../src/models');
const svc = require('../src/services/asoImportService');
const { xlsx } = require('../src/utils/safeExcel');

const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'aso-validation-'));
const HEAD = ['日期', '产品', '关键词', '今日排名', '昨日排名', '今日量级', '消耗金额'];

async function writeBook(name, rows, header = HEAD) {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([header, ...rows]), '日报');
  const file = path.join(OUT, name);
  await xlsx.writeFile(wb, file);
  return file;
}

test.before(async () => {
  await sequelize.sync({ force: true });
  const p = await AsoProduct.create({ code: 'dict', name: '词典', status: 'active' });
  await AsoKeyword.create({ product_id: p.id, keyword: '背单词', status: 'active' });
});

test.after(async () => {
  await sequelize.close();
  try { fs.rmSync(OUT, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

test('脏数据样例（1,234 / bad / q / 2026-02-30 / 重复行）预检阻断，提交整批回滚且无脏行', async () => {
  const file = await writeBook('dirty.xlsx', [
    ['2026-12-01', '词典', '背单词', 5, 6, '1,234', 'bad'],
    ['2026-12-01', '词典', '背单词', 5, 6, '1,234', 'bad'],
    ['2026-12-04', '词典', '背单词', 'q', 7, 100, 12.5],
    ['2026-02-30', '词典', '背单词', 5, 7, 100, 12.5],
  ]);
  const pv = await svc.previewDailyMetrics(file, {});
  assert.equal(pv.can_commit, false, '预检不能放行脏数据');
  assert.equal(pv.create, 0);
  const joined = pv.errors.join('\n');
  assert.match(joined, /今日量级含千分位逗号/, joined);
  assert.match(joined, /消耗金额不是有效数字/, joined);
  assert.match(joined, /今日排名不是有效数字/, joined);
  assert.match(joined, /日期不存在（2026-02-30/, joined);
  assert.match(joined, /重复/, joined);

  await assert.rejects(
    () => svc.importDailyMetrics(file, { uploader_id: 1, uploader_name: '审计' }),
    (err) => /导入已取消/.test(err.message) && Array.isArray(err.importErrors) && err.importErrors.length > 0,
  );
  const rows = await AsoDailyKeywordMetric.findAll({ raw: true, paranoid: false });
  assert.equal(rows.length, 0, '失败批次不得留下任何日报行（含 Invalid date）');
  assert.equal(await AsoSnapshot.count(), 0);
});

test('提交阶段单独拦截：重复行、负数、非法日期都不写入且计数准确', async () => {
  const dup = await writeBook('dup.xlsx', [
    ['2026-12-02', '词典', '背单词', 5, 6, 100, 12.5],
    ['2026-12-02', '词典', '背单词', 4, 5, 90, 10],
  ]);
  await assert.rejects(() => svc.importDailyMetrics(dup, { uploader_id: 1 }), /导入已取消/);
  assert.equal(await AsoDailyKeywordMetric.count({ where: { stat_date: '2026-12-02' } }), 0);

  const neg = await writeBook('negative.xlsx', [['2026-12-03', '词典', '背单词', 5, 6, -1, 12]]);
  await assert.rejects(() => svc.importDailyMetrics(neg, { uploader_id: 1 }), /导入已取消/);
  assert.equal(await AsoDailyKeywordMetric.count({ where: { stat_date: '2026-12-03' } }), 0);

  const badMonth = await writeBook('badmonth.xlsx', [['2026-13-01', '词典', '背单词', 5, 6, 1, 12]]);
  await assert.rejects(() => svc.importDailyMetrics(badMonth, { uploader_id: 1 }), /导入已取消/);
  assert.equal(await AsoDailyKeywordMetric.count({ where: { stat_date: '2026-13-01' } }), 0);
});

test('干净文件：预检 create/update 与提交结果一致，success 等于实际落库行数', async () => {
  const file = await writeBook('clean.xlsx', [
    ['2026-12-04', '词典', '背单词', 3, 5, 120, 20.5],
    ['2026-12-05', '词典', '背单词', '未覆盖', 7, 80, 10],
  ]);
  const pv = await svc.previewDailyMetrics(file, {});
  assert.equal(pv.can_commit, true, JSON.stringify(pv.errors));
  assert.equal(pv.create, 2);
  assert.equal(pv.update, 0);
  assert.deepEqual(pv.errors, []);

  const r1 = await svc.importDailyMetrics(file, { uploader_id: 1, uploader_name: '审计' });
  assert.equal(r1.success, 2);
  assert.equal(r1.error, 0);
  assert.equal(await AsoDailyKeywordMetric.count(), 2, 'success 数必须等于实际落库行数');
  const row = await AsoDailyKeywordMetric.findOne({ where: { stat_date: '2026-12-04' }, raw: true });
  assert.equal(row.today_volume, 120);
  assert.equal(Number(row.cost_amount), 20.5);
  assert.equal(row.current_rank, 3);
  assert.equal(row.rank_delta, 2);
  const noRank = await AsoDailyKeywordMetric.findOne({ where: { stat_date: '2026-12-05' }, raw: true });
  assert.equal(noRank.current_rank, null, '「未覆盖」仍记为 null（不是 0）');

  // 重新回导同一份文件 → 预检为 2 条更新，提交后仍 2 行（不新增）
  const pv2 = await svc.previewDailyMetrics(file, {});
  assert.equal(pv2.update, 2);
  assert.equal(pv2.create, 0);
  const r2 = await svc.importDailyMetrics(file, { uploader_id: 1, uploader_name: '审计' });
  assert.equal(r2.success, 2);
  assert.equal(await AsoDailyKeywordMetric.count(), 2);
});

test('数值/日期校验工具边界', () => {
  const { isRealYmd, parseStrictNumber } = svc.__private;
  assert.equal(isRealYmd('2026-12-01'), true);
  assert.equal(isRealYmd('2024-02-29'), true);
  assert.equal(isRealYmd('2026-02-29'), false);
  assert.equal(isRealYmd('2026-02-30'), false);
  assert.equal(isRealYmd('2026-13-01'), false);
  assert.equal(isRealYmd('2026-00-10'), false);
  assert.equal(isRealYmd('2026-1-1'), false);
  assert.equal(isRealYmd(''), false);

  assert.deepEqual(parseStrictNumber(''), { ok: true, value: null });
  assert.deepEqual(parseStrictNumber('123'), { ok: true, value: 123 });
  assert.deepEqual(parseStrictNumber('12.5'), { ok: true, value: 12.5 });
  assert.deepEqual(parseStrictNumber(42), { ok: true, value: 42 });
  assert.equal(parseStrictNumber('1,234').ok, false);
  assert.equal(parseStrictNumber('1,234').reason, 'comma');
  assert.equal(parseStrictNumber('bad').reason, 'not_number');
  assert.equal(parseStrictNumber('q').reason, 'not_number');
  assert.equal(parseStrictNumber('12abc').ok, false);
  assert.equal(parseStrictNumber('-3').reason, 'negative');
  assert.equal(parseStrictNumber(true).ok, false);
  assert.equal(parseStrictNumber(Infinity).ok, false);
});
