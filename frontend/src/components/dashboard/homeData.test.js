import { expect, test } from 'vitest';
import {
  periodRange,
  signingGmv,
  calendarDays,
  projectDetailHref,
  forecastHref,
  cpsQuery,
  kpiGapAndPace,
  summarizeHeatmapStats,
} from './homeData';
test('quarter/year ranges and future/missing/recorded-zero days remain distinct', () => {
  const p = { year: 2026, quarter: 'Q4', mode: 'quarter' };
  expect(periodRange(p)).toEqual({ start: '2026-10-01', end: '2026-12-31' });
  const days = calendarDays(
    p,
    [{ date: '2026-10-01', amount: 0, count: 0 }],
    '2026-11-12',
  );
  expect(days.find((d) => d.date === '2026-10-01').state).toBe('zero');
  expect(days.find((d) => d.date === '2026-10-02').state).toBe('missing');
  expect(days.find((d) => d.date === '2026-11-13').state).toBe('future');
  expect(calendarDays({ ...p, mode: 'year' }, [], '2026-11-12')).toHaveLength(
    365,
  );
});
test('signing GMV uses persisted amounts only; masked or missing fields remain missing', () => {
  expect(
    signingGmv({
      new_sign_amount: 12.34,
      renewal_amount: 23.45,
      actual_amount: 30,
    }),
  ).toBeCloseTo(35.79);
  expect(signingGmv({ new_sign: 3, renewal: 4, unit_price: 999 })).toBeNull();
  expect(signingGmv({ new_sign_amount: null, renewal_amount: 0 })).toBeNull();
});
test('prediction links preserve actual selected period and CPS dimensions without leaking them into overall forecast', () => {
  const p = { mode: 'year', year: 2025, quarter: 'Q4' },
    f = { channels: [1, 2], products: [3] };
  expect(forecastHref('cps', p, f)).toBe(
    '/cps?tab=forecast&mode=year&year=2025&quarter=Q4&channel_ids=1%2C2&product_ids=3',
  );
  expect(forecastHref('business', p, f)).toBe(
    '/forecast?mode=year&year=2025&quarter=Q4',
  );
});

test('future CPS period has no request rather than an inverted range', () => {
  expect(
    cpsQuery({ year: 2027, quarter: 'Q1', mode: 'quarter' }, {}, '2026-11-12'),
  ).toBeNull();
});

test('project detail links use the actual project cycle for an annual view', () => {
  const period = { mode: 'year', year: 2026, quarter: 'Q4' };
  expect(
    projectDetailHref(
      { id: 7, management_mode: 'delivery', year: 2026, quarter: 'Q1' },
      period,
    ),
  ).toBe('/projects?focus=7&year=2026&quarter=Q1');
  expect(
    projectDetailHref(
      {
        id: 8,
        management_mode: 'continuous',
        goal_period: { year: 2026, quarter: 'Q2' },
        year: 2025,
        quarter: 'Q1',
      },
      period,
    ),
  ).toBe('/projects?focus=8&year=2026&quarter=Q2');
  expect(
    projectDetailHref(
      { id: 7, year: 2026, quarter: 'Q1' },
      { ...period, mode: 'quarter', quarter: 'Q4' },
    ),
  ).toBe('/projects?focus=7&year=2026&quarter=Q4');
});

test('kpiGapAndPace handles active gap, period-end zero days, missing target, and achieved without divide-by-zero or negative pace', () => {
  const q4 = { year: 2026, quarter: 'Q4', mode: 'quarter' };
  const active = kpiGapAndPace({ value: 100, target: 200, period: q4, asOfDate: '2026-12-21' });
  expect(active.state).toBe('active');
  expect(active.gap).toBe(100);
  expect(active.remainingDays).toBe(10);
  expect(active.dailyRequired).toBeCloseTo(10);

  const ended = kpiGapAndPace({ value: 150, target: 200, period: q4, asOfDate: '2026-12-31' });
  expect(ended.state).toBe('ended');
  expect(ended.remainingDays).toBe(0);
  expect(ended.dailyRequired).toBeNull();
  expect(ended.gap).toBe(50);

  const achieved = kpiGapAndPace({ value: 230, target: 200, period: q4, asOfDate: '2026-12-15' });
  expect(achieved.state).toBe('achieved');
  expect(achieved.dailyRequired).toBeNull();

  const noTarget = kpiGapAndPace({ value: 100, target: null, period: q4, asOfDate: '2026-12-15' });
  expect(noTarget.state).toBe('no_target');
  expect(noTarget.gap).toBeNull();
  expect(noTarget.dailyRequired).toBeNull();

  const missingVal = kpiGapAndPace({ value: null, target: 200, period: q4, asOfDate: '2026-12-15' });
  expect(missingVal.state).toBe('no_target');
});

test('summarizeHeatmapStats divides only by recorded days, distinguishes zero from missing, and returns null on all-missing', () => {
  const emptyStats = summarizeHeatmapStats([
    { date: '2026-10-01', state: 'missing', value: null },
    { date: '2026-10-02', state: 'future', value: null },
  ]);
  expect(emptyStats.recordedDays).toBe(0);
  expect(emptyStats.missingDays).toBe(1);
  expect(emptyStats.dailyAvg).toBeNull();
  expect(emptyStats.peakDay).toBeNull();

  const mixed = summarizeHeatmapStats([
    { date: '2026-10-01', state: 'value', value: 30000 },
    { date: '2026-10-02', state: 'zero', value: 0 },
    { date: '2026-10-03', state: 'missing', value: null },
    { date: '2026-10-04', state: 'value', value: -3000 },
  ]);
  expect(mixed.recordedDays).toBe(3);
  expect(mixed.zeroDays).toBe(1);
  expect(mixed.negativeDays).toBe(1);
  expect(mixed.missingDays).toBe(1);
  expect(mixed.dailyAvg).toBeCloseTo(9000);
  expect(mixed.peakDay).toEqual({ date: '2026-10-01', value: 30000 });
  expect(mixed.lowestDay).toEqual({ date: '2026-10-04', value: -3000 });
});
