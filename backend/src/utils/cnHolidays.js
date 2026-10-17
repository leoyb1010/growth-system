/**
 * 中国大陆工作日日历：法定节假日与调休上班日。
 * 数据来源：国务院办公厅每年 11 月前后发布的《关于 X 年部分节假日安排的通知》。
 *   2025：国办发明电〔2024〕12 号  2026：2025-11-04 发布
 * 每年发布新安排后在 CALENDAR 补一年；也可以不改代码，用 CN_HOLIDAYS_FILE 指向同结构的 JSON
 * （{ "2027": { "off": [["2027-01-01","2027-01-03"]], "work": ["2027-01-04"] } }）。
 * 没有日历的年份按「周一至周五上班」处理，并通过 hasCalendar 暴露给启动自检。
 *
 * 预填（2026-10 H5）：国办通知通常 11 月发布，而 1 月 1 日起日报、周报外发、POPO 工作时段都要用下一年日历。
 * 下一年还没发布时按往年惯例预填一份（元旦 / 春节 / 清明 / 劳动节 / 端午 / 中秋 / 国庆及调休），标 `prefilled: true`：
 *   · isWorkday 照常使用预填数据（比「周一至周五」更接近真实，春节调休不会整段判错）；
 *   · hasCalendar 只认正式日历（预填不算），启动自检照旧提示缺失；
 *   · checkNextYearCalendar 每天自检：12 月 1 日起下一年缺失或仍是预填 → 告警管理员；当年仍是预填 → 任何时候都告警。
 * 国办发布后：用正式安排替换预填那一年（去掉 prefilled），或用 CN_HOLIDAYS_FILE 覆盖（同年份整体覆盖内置数据）。
 */
const fs = require('fs');

const CALENDAR = {
  2025: {
    off: [
      ['2025-01-01', '2025-01-01'], ['2025-01-28', '2025-02-04'], ['2025-04-04', '2025-04-06'],
      ['2025-05-01', '2025-05-05'], ['2025-05-31', '2025-06-02'], ['2025-10-01', '2025-10-08'],
    ],
    work: ['2025-01-26', '2025-02-08', '2025-04-27', '2025-09-28', '2025-10-11'],
  },
  2026: {
    off: [
      ['2026-01-01', '2026-01-03'], ['2026-02-15', '2026-02-23'], ['2026-04-04', '2026-04-06'],
      ['2026-05-01', '2026-05-05'], ['2026-06-19', '2026-06-21'], ['2026-09-25', '2026-09-27'],
      ['2026-10-01', '2026-10-07'],
    ],
    work: ['2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10'],
  },
  // 2027：**预填**，国办尚未发布（2026-10-17）。按往年惯例推算：
  //   元旦 1/1(五)–1/3；春节除夕 2/5(五)、初一 2/6，放 2/5–2/13 九天，2/14(日)、2/20(六)补班；
  //   清明 4/5(一)，放 4/3–4/5；劳动节 5/1–5/5，5/8(六)补班；端午 6/9(三)、中秋 9/15(三) 各放当天不调休；
  //   国庆 10/1(五)–10/7，9/26(日)、10/9(六)补班。正式通知发布后整年替换，并删掉 prefilled。
  2027: {
    prefilled: true,
    off: [
      ['2027-01-01', '2027-01-03'], ['2027-02-05', '2027-02-13'], ['2027-04-03', '2027-04-05'],
      ['2027-05-01', '2027-05-05'], ['2027-06-09', '2027-06-09'], ['2027-09-15', '2027-09-15'],
      ['2027-10-01', '2027-10-07'],
    ],
    work: ['2027-02-14', '2027-02-20', '2027-05-08', '2027-09-26', '2027-10-09'],
  },
};

const DAY_MS = 86400000;
const toUtc = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
const fromUtc = (t) => new Date(t).toISOString().slice(0, 10);

function loadExtra() {
  const file = process.env.CN_HOLIDAYS_FILE;
  if (!file) return {};
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; }
  catch (err) { console.error(`[节假日] 读取 CN_HOLIDAYS_FILE 失败，仅用内置日历: ${err.message}`); return {}; }
}

let index = null;
function build() {
  const off = new Set(); const work = new Set(); const years = new Set(); const prefilled = new Set();
  for (const [year, cal] of Object.entries({ ...CALENDAR, ...loadExtra() })) {
    if (!cal || typeof cal !== 'object') continue;
    if (cal.prefilled === true) prefilled.add(Number(year));
    else years.add(Number(year));
    for (const [from, to] of cal.off || []) {
      for (let t = toUtc(from); t <= toUtc(to || from); t += DAY_MS) off.add(fromUtc(t));
    }
    for (const d of cal.work || []) work.add(d);
  }
  return { off, work, years, prefilled };
}
const getIndex = () => { if (!index) index = build(); return index; };

function isValidDate(d) {
  return typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
}

/** @param {string} date YYYY-MM-DD（业务时区日期） */
function isWorkday(date) {
  if (!isValidDate(date)) throw new TypeError(`isWorkday 需要 YYYY-MM-DD，收到 ${date}`);
  const { off, work } = getIndex();
  if (work.has(date)) return true;
  if (off.has(date)) return false;
  const dow = new Date(toUtc(date)).getUTCDay();
  return dow >= 1 && dow <= 5;
}

function isHoliday(date) {
  return getIndex().off.has(date);
}

/** 严格早于 date 的最近一个工作日；最多回看 30 天（最长假期也远小于此）。 */
function previousWorkday(date) {
  let t = toUtc(date);
  for (let i = 0; i < 30; i++) {
    t -= DAY_MS;
    const d = fromUtc(t);
    if (isWorkday(d)) return d;
  }
  return fromUtc(toUtc(date) - DAY_MS);
}

/** 是否有该年的**正式**日历（预填不算）。 */
function hasCalendar(year) {
  return getIndex().years.has(Number(year));
}

/** 'official' | 'prefilled' | 'missing' */
function calendarStatus(year) {
  const idx = getIndex();
  if (idx.years.has(Number(year))) return 'official';
  if (idx.prefilled.has(Number(year))) return 'prefilled';
  return 'missing';
}

/**
 * 日历自检（每天调用一次，告警由 adminAlertService 节流）：
 *  - 当年缺失或仍是预填 → 告警（任何时候）；
 *  - 12 月 1 日起，下一年缺失或仍是预填 → 告警。
 * 返回 { year, status, nextYear, nextStatus, alerted }，便于单测与日志。
 * @param {string} today YYYY-MM-DD（业务时区）
 */
function checkNextYearCalendar(today = require('./businessDate').todayString(), notify = null) {
  if (!isValidDate(today)) throw new TypeError(`checkNextYearCalendar 需要 YYYY-MM-DD，收到 ${today}`);
  const year = Number(today.slice(0, 4));
  const status = calendarStatus(year);
  const nextYear = year + 1;
  const nextStatus = calendarStatus(nextYear);
  const problems = [];
  if (status !== 'official') problems.push(`${year} 年${status === 'prefilled' ? '仍是按惯例预填的日历' : '没有日历（按周一至周五判断）'}`);
  if (today.slice(5) >= '12-01' && nextStatus !== 'official') {
    problems.push(`${nextYear} 年${nextStatus === 'prefilled' ? '仍是按惯例预填的日历' : '没有日历，1 月 1 日起将按周一至周五判断'}`);
  }
  if (!problems.length) return { year, status, nextYear, nextStatus, alerted: false };
  const send = notify || ((key, title, detail) => require('../services/adminAlertService').notifyAdmin(key, title, detail));
  const detail = `${problems.join('；')}。日报、周报外发、POPO 工作时段都按这份日历判断工作日。`
    + '请在国务院办公厅发布当年节假日安排后，更新 backend/src/utils/cnHolidays.js（去掉 prefilled）或用 CN_HOLIDAYS_FILE 指向正式日历。';
  Promise.resolve(send(`cn_holidays_calendar:${year}`, '法定节假日日历需要更新', detail))
    .catch((e) => console.error('[节假日] 日历告警未送达:', e.message));
  console.warn(`[节假日] ${detail}`);
  return { year, status, nextYear, nextStatus, alerted: true };
}

module.exports = {
  isWorkday, isHoliday, previousWorkday, hasCalendar, calendarStatus, checkNextYearCalendar,
  _internal: { CALENDAR, reset: () => { index = null; } },
};
