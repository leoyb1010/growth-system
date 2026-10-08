function reportingYear(value, fallback = new Date().getFullYear()) {
  const year = value === undefined || value === '' ? fallback : Number(value);
  if (!['number', 'string', 'undefined'].includes(typeof value) || !Number.isInteger(year) || year < 2000 || year > 2199) {
    throw Object.assign(new Error('年份必须为 2000–2199 的整数'), { status: 400 });
  }
  return year;
}

function resolveReportingPeriod(query = {}, now = new Date()) {
  const year = reportingYear(query.year, now.getFullYear());
  const currentQuarter = `Q${Math.floor(now.getMonth() / 3) + 1}`;
  const quarter = query.quarter || currentQuarter;
  const mode = query.mode || 'quarter';
  if (!['quarter', 'year'].includes(mode) || typeof quarter !== 'string' || !/^Q[1-4]$/.test(quarter)) {
    throw Object.assign(new Error('期间必须为 Q1–Q4 或全年'), { status: 400 });
  }
  const month = mode === 'year' ? 0 : (Number(quarter[1]) - 1) * 3;
  const start = new Date(year, month, 1);
  const end = new Date(year, mode === 'year' ? 12 : month + 3, 1);
  const last = new Date(end.getTime() - 1);
  return { year, quarter, mode, start, end: last, asOf: now < end ? now : last,
    isCurrent: year === now.getFullYear() && (mode === 'year' || quarter === currentQuarter),
    isHistorical: end <= now, isFuture: start > now };
}

module.exports = { reportingYear, resolveReportingPeriod };
