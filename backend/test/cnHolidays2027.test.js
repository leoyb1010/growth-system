/**
 * H5：2027 节假日预填 + 日历自检告警。
 * 旧代码：没有 2027，春节（2/8 周一）被判成工作日；缺日历只在启动时 console.warn 一行，没人看见。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const holidays = require('../src/utils/cnHolidays');

test('2027 预填：春节 / 国庆按惯例放假、调休日上班；hasCalendar 只认正式日历', () => {
  holidays._internal.reset();
  assert.equal(holidays.calendarStatus(2026), 'official');
  assert.equal(holidays.calendarStatus(2027), 'prefilled');
  assert.equal(holidays.calendarStatus(2028), 'missing');
  assert.equal(holidays.hasCalendar(2027), false, '预填不算正式日历（启动自检照旧提示）');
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
  assert.equal(holidays.previousWorkday('2027-02-15'), '2027-02-14');
});

test('日历自检：11 月不告警；12 月 1 日起下一年仍是预填 → 告警；当年预填任何时候都告警', () => {
  holidays._internal.reset();
  const sent = [];
  const notify = async (key, title, detail) => { sent.push({ key, title, detail }); return true; };
  assert.equal(holidays.checkNextYearCalendar('2026-11-30', notify).alerted, false);
  assert.equal(sent.length, 0);

  const r = holidays.checkNextYearCalendar('2026-12-01', notify);
  assert.equal(r.alerted, true);
  assert.equal(r.nextStatus, 'prefilled');
  assert.equal(sent.length, 1);
  assert.match(sent[0].detail, /2027 年仍是按惯例预填的日历/);

  sent.length = 0;
  holidays.checkNextYearCalendar('2027-06-01', notify);
  assert.equal(sent.length, 1, '2027 年过半仍是预填：照样告警');
  assert.match(sent[0].detail, /2027 年仍是按惯例预填/);

  sent.length = 0;
  holidays.checkNextYearCalendar('2027-12-02', notify);
  assert.match(sent[0].detail, /2028 年没有日历/);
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
    assert.equal(holidays.isWorkday('2027-02-08'), true, '文件整年覆盖内置预填');
    const sent = [];
    assert.equal(holidays.checkNextYearCalendar('2026-12-15', async (...a) => { sent.push(a); }).alerted, false);
    assert.equal(sent.length, 0);
  } finally {
    if (prev === undefined) delete process.env.CN_HOLIDAYS_FILE; else process.env.CN_HOLIDAYS_FILE = prev;
    holidays._internal.reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
