import dayjs from 'dayjs';
import {
  readReportingPeriod,
  reportingPeriodKey,
} from '../../utils/reportingPeriod';
export const finite = (value) =>
  value !== null &&
  value !== undefined &&
  value !== '' &&
  Number.isFinite(Number(value))
    ? Number(value)
    : null;
export const numberText = (value, digits = 1) =>
  finite(value) === null
    ? '—'
    : Number(value).toLocaleString('zh-CN', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
export function businessToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}
export function businessYesterday(now = new Date()) {
  return dayjs(businessToday(now)).subtract(1, 'day').format('YYYY-MM-DD');
}
/** Match the server's default business calendar without changing other pages' period parsing. */
export function readHomeReportingPeriod(params, now = new Date()) {
  const [year, month, day] = businessToday(now).split('-').map(Number);
  return readReportingPeriod(params, new Date(year, month - 1, day));
}
export const yuanToWan = (value) =>
  finite(value) === null ? null : Number(value) / 10000;
export function periodRange(period) {
  const month =
    period.mode === 'year' ? 0 : (Number(period.quarter.slice(1)) - 1) * 3;
  const start = dayjs(new Date(period.year, month, 1)).format('YYYY-MM-DD');
  const end = dayjs(
    new Date(period.year, period.mode === 'year' ? 12 : month + 3, 0),
  ).format('YYYY-MM-DD');
  return { start, end };
}
export const signingGmv = (row) =>
  finite(row?.new_sign_amount) === null || finite(row?.renewal_amount) === null
    ? null
    : Number(row.new_sign_amount) + Number(row.renewal_amount);
export const parseDimensionIds = (raw) => [
  ...new Set(
    String(raw || '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n > 0),
  ),
];
export function calendarDays(period, rows = [], cutoff = businessYesterday()) {
  const { start, end } = periodRange(period),
    byDate = new Map(rows.map((row) => [String(row.date).slice(0, 10), row]));
  const days = [];
  for (
    let d = dayjs(start);
    d.format('YYYY-MM-DD') <= end;
    d = d.add(1, 'day')
  ) {
    const date = d.format('YYYY-MM-DD'),
      row = byDate.get(date),
      value = finite(row?.amount);
    days.push({
      date,
      row,
      value,
      state:
        date > cutoff
          ? 'future'
          : !row
            ? 'missing'
            : value === null
              ? 'masked'
              : value === 0
                ? 'zero'
                : 'value',
    });
  }
  return days;
}
export const projectPreferenceKey = (userId, period) =>
  `leobms:home-focus:v1:${userId}:${reportingPeriodKey(period)}`;
export function readProjectPreference(raw) {
  try {
    const ids = JSON.parse(raw);
    return Array.isArray(ids)
      ? [
          ...new Set(
            ids
              .filter((id) => typeof id === 'number' || typeof id === 'string')
              .map(String),
          ),
        ].slice(0, 3)
      : null;
  } catch {
    return null;
  }
}
export function forecastHref(kind, period, filters = {}) {
  // Stable ordering keeps URLs shareable and easy to inspect.
  const ordered = new URLSearchParams(
    kind === 'cps' ? { tab: 'forecast' } : {},
  );
  for (const key of ['mode', 'year', 'quarter'])
    ordered.set(key, String(period[key]));
  if (kind === 'cps') {
    if (filters.channels?.length)
      ordered.set('channel_ids', filters.channels.join(','));
    if (filters.products?.length)
      ordered.set('product_ids', filters.products.join(','));
  }
  return `${kind === 'cps' ? '/cps' : '/forecast'}?${ordered}`;
}
export function homeHref(period, filters = {}) {
  const href = forecastHref('cps', period, filters);
  return '/?' + href.split('?')[1].replace(/^tab=forecast&/, '');
}
export function cpsQuery(period, filters = {}, cutoff = businessYesterday()) {
  const r = periodRange(period);
  if (r.start > cutoff) return null;
  return {
    start_date: r.start,
    end_date: r.end < cutoff ? r.end : cutoff,
    granularity: 'day',
    ...(filters.channels?.length
      ? { channel_ids: filters.channels.join(',') }
      : {}),
    ...(filters.products?.length
      ? { product_ids: filters.products.join(',') }
      : {}),
  };
}
