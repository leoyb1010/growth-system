/**
 * 中国大陆工作日日历：法定节假日与调休上班日。
 * 数据来源：国务院办公厅每年 11 月前后发布的《关于 X 年部分节假日安排的通知》。
 *   2025：国办发明电〔2024〕12 号  2026：2025-11-04 发布
 * 每年发布新安排后在 CALENDAR 补一年；也可以不改代码，用 CN_HOLIDAYS_FILE 指向同结构的 JSON
 * （{ "2027": { "off": [["2027-01-01","2027-01-03"]], "work": ["2027-01-04"] } }）。
 * 没有日历的年份按「周一至周五上班」处理，并通过 hasCalendar 暴露给启动自检。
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
  const off = new Set(); const work = new Set(); const years = new Set();
  for (const [year, cal] of Object.entries({ ...CALENDAR, ...loadExtra() })) {
    years.add(Number(year));
    for (const [from, to] of cal.off || []) {
      for (let t = toUtc(from); t <= toUtc(to || from); t += DAY_MS) off.add(fromUtc(t));
    }
    for (const d of cal.work || []) work.add(d);
  }
  return { off, work, years };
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

/** 从上一个工作日（不含）到 date（不含）之间的非工作日，即「上次发完之后漏掉的日子」。 */
function skippedDaysBefore(date) {
  const prev = previousWorkday(date);
  const out = [];
  for (let t = toUtc(prev) + DAY_MS; t < toUtc(date); t += DAY_MS) out.push(fromUtc(t));
  return out;
}

function hasCalendar(year) {
  return getIndex().years.has(Number(year));
}

module.exports = {
  isWorkday, isHoliday, previousWorkday, skippedDaysBefore, hasCalendar,
  _internal: { CALENDAR, reset: () => { index = null; } },
};
