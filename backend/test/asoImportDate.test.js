/**
 * ASO 日报导入：日期必须来自表格本身（2026-09-02 用户反馈的线上 bug）
 * ------------------------------------------------------------------
 * 现场：用户 9 月 2 日导入 9 月 1 日的词典日报，系统把全部 179 行记成 9 月 2 日。
 *
 * 根因是两件事叠加：
 *  1. getCell 对表头**精确匹配**，而用户模板的表头是「日期`」（尾部一个反引号，
 *     多半是粘贴带出来的）——匹配不上，取到空；
 *  2. 取空之后兜底是 todayString()，于是静默替换成「导入操作当天」。
 *
 * 日报的日期就是数据的身份，猜错了会把昨天的数据写进今天且毫无提示。
 * 这里同时钉死两条：表头要能容错，取不到日期必须报错而不是兜底。
 */
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const { readWorkbook, sheetToJson } = require('../src/utils/safeExcel');
const { __private } = require('../src/services/asoImportService');
const { todayString } = require('../src/utils/businessDate');

async function rowFromHeader(header, dateValue = '2026/9/1') {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('S');
  ws.addRow([header, '关键词', '今日排名']);
  ws.addRow([dateValue, '谷歌翻译', 10]);
  const file = path.join(os.tmpdir(), `aso_date_${Date.now()}_${Math.random().toString(36).slice(2)}.xlsx`);
  await wb.xlsx.writeFile(file);
  try {
    const book = await readWorkbook(file);
    return sheetToJson(book.Sheets[book.SheetNames[0]], { defval: '' })[0];
  } finally {
    fs.unlinkSync(file);
  }
}

test('导入日期取自表格：常见表头写法都要认出来（含线上踩到的「日期`」）', async () => {
  // 「日期`」是用户真实模板里的写法，正是它让整批数据被改成导入当天
  for (const header of ['日期', '日期`', ' 日期 ', '统计日期', '数据日期', '日期(必填)', '日期：', 'stat_date']) {
    const raw = await rowFromHeader(header);
    const got = __private.resolveRowDate(raw, {});
    assert.equal(got, '2026-09-01', `表头「${header}」应解析出表格里的 2026-09-01，实际 ${got || '(空)'}`);
    assert.notEqual(got, todayString(), `表头「${header}」绝不能落成导入当天`);
  }
});

test('取不到日期时必须报错，不得兜底成今天', async () => {
  // 表头与日期无关 → 取不到 → 返回空串，让调用方把这一行判为错误
  const raw = await rowFromHeader('关键词日期');
  assert.equal(__private.resolveRowDate(raw, {}), '', '识别不出日期列时必须返回空串（调用方会报错）');

  // 空值同理
  const blank = await rowFromHeader('日期', '');
  assert.equal(__private.resolveRowDate(blank, {}), '', '日期单元格为空时不得兜底成今天');

  // 但调用方显式指定的日期仍然可以用——那是人明确给的，不是猜的
  assert.equal(__private.resolveRowDate(blank, { stat_date: '2026-08-15' }), '2026-08-15');
});

test('表头归一只去噪，不把不同的列合并成同一列', () => {
  const n = __private.normalizeHeaderKey;
  assert.equal(n('日期`'), n('日期'));
  assert.equal(n(' 日期 '), n('日期'));
  assert.equal(n('日期(必填)'), n('日期'));
  // 反例：这些是不同的列，归一化后必须仍然不同，否则会张冠李戴
  assert.notEqual(n('昨日排名'), n('今日排名'));
  assert.notEqual(n('昨日量级'), n('今日量级'));
  assert.notEqual(n('搜索指数'), n('流行度'));
});
