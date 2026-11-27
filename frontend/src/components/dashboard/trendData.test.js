import { expect, test } from 'vitest';
import { buildLineSegments, buildTrendSeries, shiftYmd, stepTrendDate } from './trendData';

test('shiftYmd performs pure YYYY-MM-DD calendar arithmetic across month/year boundaries', () => {
  expect(shiftYmd('2026-03-01', -1)).toBe('2026-02-28');
  expect(shiftYmd('2026-12-31', 1)).toBe('2027-01-01');
});

test('buildTrendSeries distinguishes recorded zero from missing, breaks lines on missing, and computes 7d MA only with >=3 recorded days', () => {
  const period = { mode: 'quarter', year: 2026, quarter: 'Q4' };
  const rows = [
    { date: '2026-10-01', new_sign_amount: 10000, renewal_amount: 20000, amount: 28000, count: 5 }, // 30000
    { date: '2026-10-02', new_sign_amount: 0, renewal_amount: 0, amount: 0, count: 0 },             // recorded 0
    // 2026-10-03 missing
    { date: '2026-10-04', new_sign_amount: 15000, renewal_amount: 15000, amount: 30000, count: 6 }, // 30000 (3rd recorded in 7d -> avg 20000)
  ];
  const pts = buildTrendSeries(period, rows, '2026-10-05');
  expect(pts).toHaveLength(5);
  expect(pts[0].state).toBe('value');
  expect(pts[0].signingGmv).toBe(30000);
  expect(pts[0].ma7).toBeNull(); // only 1 recorded day
  expect(pts[1].state).toBe('zero');
  expect(pts[1].signingGmv).toBe(0);
  expect(pts[1].ma7).toBeNull(); // only 2 recorded days
  expect(pts[2].state).toBe('missing');
  expect(pts[2].signingGmv).toBeNull();
  expect(pts[2].ma7).toBeNull(); // still 2 recorded days
  expect(pts[3].signingGmv).toBe(30000);
  expect(pts[3].ma7).toBeCloseTo(20000); // (30000 + 0 + 30000) / 3, missing day excluded from denominator

  const { segments, isolated } = buildLineSegments(pts, (p) => p.signingGmv);
  expect(segments).toHaveLength(1); // Oct 1-2
  expect(segments[0]).toHaveLength(2);
  expect(isolated).toHaveLength(1); // Oct 4 is isolated after missing Oct 3
  expect(isolated[0].point.date).toBe('2026-10-04');
});

test('stepTrendDate steps natural day by natural day and lands on missing days without skipping', () => {
  const pts = buildTrendSeries(
    { mode: 'quarter', year: 2026, quarter: 'Q4' },
    [
      { date: '2026-10-01', new_sign_amount: 10000, renewal_amount: 0 },
      { date: '2026-10-03', new_sign_amount: 20000, renewal_amount: 0 },
    ],
    '2026-10-03',
  );
  expect(stepTrendDate(pts, '2026-10-01', 1)).toBe('2026-10-02'); // lands on missing Oct 2
  expect(stepTrendDate(pts, '2026-10-02', 1)).toBe('2026-10-03');
  expect(stepTrendDate(pts, '2026-10-03', 1)).toBe('2026-10-03'); // clamped
  expect(stepTrendDate(pts, '2026-10-01', -1)).toBe('2026-10-01'); // clamped
});
