import { expect, test } from 'vitest';
import {
  amountPresentation,
  dayReceiptChange,
  kpiPresentation,
  projectPresentationTone,
} from './heatPresentation';
const day = (date, value, state = 'value') => ({ date, value, state });
test('original KPI pace meanings stay up for ahead/achieved, upSoft near pace, down behind and neutral missing', () => {
  expect(kpiPresentation(105, 100, 60).tone).toBe('up');
  expect(kpiPresentation(70, 100, 60).tone).toBe('up');
  expect(kpiPresentation(58, 100, 60).tone).toBe('upSoft');
  expect(kpiPresentation(40, 100, 60).tone).toBe('down');
  expect(kpiPresentation(null, 100, 60).tone).toBe('mute');
  expect(kpiPresentation(40, 100, null).tone).toBe('mute');
  expect(projectPresentationTone('进行中', 40)).toBe('neutral');
  expect(projectPresentationTone('需关注', null)).toBe('downSoft');
  expect(projectPresentationTone('风险', 80)).toBe('down');
  expect(projectPresentationTone('完成', 100)).toBe('up');
});
test('amount mode never marks a low positive receipt as negative and ties keep the same band', () => {
  expect(amountPresentation(1, [1, 2, 3, 4, 5]).tone).toBe('up');
  expect(amountPresentation(1, [1, 2, 3, 4, 5]).tier).toBe(1);
  expect(amountPresentation(-1, [1, 2, 3]).tone).toBe('down');
  expect(amountPresentation(0, [1, 2, 3]).tone).toBe('neutral');
  expect(amountPresentation(2, [1, 2, 2, 3]).tier).toBe(
    amountPresentation(2, [1, 2, 2, 3]).tier,
  );
});
test('daily change requires the immediately previous natural day and a strictly positive unmasked base', () => {
  const current = day('2026-10-03', 120);
  expect(dayReceiptChange(current, day('2026-10-01', 100)).comparable).toBe(
    false,
  );
  for (const previous of [
    undefined,
    day('2026-10-02', null, 'missing'),
    day('2026-10-02', null, 'masked'),
    day('2026-10-02', 0, 'zero'),
    day('2026-10-02', -100),
  ])
    expect(dayReceiptChange(current, previous).comparable).toBe(false);
  expect(
    dayReceiptChange(current, day('2026-10-02', 0, 'zero')).reason,
  ).toContain('非正值');
  expect(dayReceiptChange(current, day('2026-10-02', -100)).reason).toContain(
    '非正值',
  );
  expect(
    dayReceiptChange(day('2026-10-03', null, 'masked'), day('2026-10-02', 100))
      .comparable,
  ).toBe(false);
});
test('real daily increases are up, decreases and current net refunds down, tiny moves flat, with original five strength thresholds', () => {
  const previous = day('2026-10-02', 100);
  expect(dayReceiptChange(day('2026-10-03', 120), previous)).toMatchObject({
    comparable: true,
    tone: 'up',
    pct: 20,
    tier: 3,
  });
  expect(
    dayReceiptChange(day('2026-10-03', 0, 'zero'), previous),
  ).toMatchObject({ comparable: true, tone: 'down', pct: -100, tier: 5 });
  expect(dayReceiptChange(day('2026-10-03', -20), previous)).toMatchObject({
    comparable: true,
    tone: 'down',
    pct: -120,
    tier: 5,
  });
  expect(dayReceiptChange(day('2026-10-03', 100), previous)).toMatchObject({
    comparable: true,
    tone: 'neutral',
    pct: 0,
    tier: 0,
  });
  expect(dayReceiptChange(day('2026-10-03', 100.4), previous).tone).toBe(
    'neutral',
  );
  for (const [delta, tier] of [
    [0.5, 1],
    [3, 2],
    [10, 3],
    [25, 4],
    [50, 5],
  ])
    expect(
      dayReceiptChange(day('2026-10-03', 100 + delta), previous).tier,
    ).toBe(tier);
});
