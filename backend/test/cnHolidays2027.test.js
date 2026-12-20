const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const holidays = require('../src/utils/cnHolidays');

test('2027 正式日历：法定假期、春节前后补班与自检', () => {
  holidays._internal.reset();
  assert.equal(holidays.calendarStatus(2026), 'official');
  assert.equal(holidays.calendarStatus(2027), 'official');
  assert.equal(holidays.calendarStatus(2028), 'missing');
  assert.equal(holidays.hasCalendar(2027), true);
  assert.equal(holidays.isWorkday('2027-01-01'), false, '元旦');
  assert.equal(holidays.isWorkday('2027-02-08'), false, '春节初三（周一）');
  assert.equal(holidays.isWorkday('2027-02-12'), false, '春节假期（周五）');
  assert.equal(holidays.isWorkday('2027-02-14'), true, '春节后调休周日');
  assert.equal(holidays.isWorkday('2027-04-05'), false, '清明');
  assert.equal(holidays.isWorkday('2027-05-04'), false, '劳动节');
  assert.equal(holidays.isWorkday('2027-05-08'), true, '劳动节调休周六');
  assert.equal(holidays.isWorkday('2027-10-06'), false, '国庆');
  assert.equal(holidays.isWorkday('2027-09-26'), true, '国庆前调休周日');
  assert.equal(holidays.isWorkday('2027-03-03'), true, '普通周三');
  assert.equal(holidays.isWorkday('2027-01-31'), true);
  assert.equal(holidays.isWorkday('2027-02-20'), false);
  assert.equal(holidays.isWorkday('2027-06-09'), false);
  assert.equal(holidays.isWorkday('2027-09-15'), false);
  assert.equal(holidays.isWorkday('2027-10-09'), true);
  assert.equal(holidays.previousWorkday('2027-02-15'), '2027-02-14');
  for (const date of ['2026-12-01', '2026-12-31', '2027-01-01', '2027-11-30']) {
    assert.equal(holidays.checkNextYearCalendar(date, assert.fail).alerted, false);
  }
});

test('预填年份可计算工作日，但从上年 12 月起仍应告警，缺失年份亦然', (t) => {
  const calendar = holidays._internal.CALENDAR;
  const old = calendar[2028];
  t.after(() => {
    if (old) calendar[2028] = old; else delete calendar[2028];
    holidays._internal.reset();
  });
  calendar[2028] = { prefilled: true, off: [['2028-01-03', '2028-01-03']] };
  holidays._internal.reset();
  assert.equal(holidays.hasCalendar(2028), false);
  assert.equal(holidays.isWorkday('2028-01-03'), false);
  const sent = [];
  const notify = (key, title, detail) => sent.push(detail);
  assert.equal(holidays.checkNextYearCalendar('2027-11-30', notify).alerted, false);
  assert.equal(holidays.checkNextYearCalendar('2027-12-01', notify).nextStatus, 'prefilled');
  assert.equal(holidays.checkNextYearCalendar('2028-06-01', notify).alerted, true);
  assert.equal(sent.length, 2);
  assert.ok(sent.every(detail => detail.includes('2028 年仍是按惯例预填')));
  holidays.checkNextYearCalendar('2028-12-02', notify);
  assert.match(sent[2], /2029 年没有日历/);
});

test('CN_HOLIDAYS_FILE 覆盖：给出正式 2027（不带 prefilled）→ 状态 official、不再告警', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cnh-'));
  const file = path.join(dir, 'h.json');
  fs.writeFileSync(file, JSON.stringify({ 2027: { off: [['2027-01-01', '2027-01-01']], work: [] } }));
  const prev = process.env.CN_HOLIDAYS_FILE;
  process.env.CN_HOLIDAYS_FILE = file;
  holidays._internal.reset();
  try {
    assert.equal(holidays.calendarStatus(2027), 'official');
    assert.equal(holidays.hasCalendar(2027), true);
    assert.equal(holidays.isWorkday('2027-02-08'), true, '文件整年覆盖内置日历');
    const sent = [];
    assert.equal(holidays.checkNextYearCalendar('2026-12-15', async (...a) => { sent.push(a); }).alerted, false);
    assert.equal(sent.length, 0);
  } finally {
    if (prev === undefined) delete process.env.CN_HOLIDAYS_FILE; else process.env.CN_HOLIDAYS_FILE = prev;
    holidays._internal.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
