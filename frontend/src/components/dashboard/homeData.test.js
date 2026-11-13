import { expect, test } from 'vitest';
import {
  periodRange,
  signingGmv,
  calendarDays,
  projectPreferenceKey,
  readProjectPreference,
  forecastHref,
  cpsQuery,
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
test('local focus preference isolates user and period, retains explicit empty selection, and caps to three', () => {
  const p = { mode: 'quarter', year: 2026, quarter: 'Q4' };
  expect(projectPreferenceKey(1, p)).not.toBe(projectPreferenceKey(2, p));
  expect(projectPreferenceKey(1, p)).not.toBe(
    projectPreferenceKey(1, { ...p, mode: 'year' }),
  );
  expect(readProjectPreference('[]')).toEqual([]);
  expect(readProjectPreference('[1,2,3,4,1]')).toEqual(['1', '2', '3']);
  expect(readProjectPreference('bad')).toBeNull();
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
