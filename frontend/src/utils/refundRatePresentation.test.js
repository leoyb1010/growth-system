import { expect, test } from 'vitest';
import { refundRateToken } from './refundRatePresentation';
import { LIGHT, DARK } from '../theme/tokens';
import contrastLib from '../../../backend/scripts/lib/contrast';

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const composite = (rgba, base) => {
  const n = rgba.match(/[\d.]+/g).map(Number);
  return base.map((b, i) => n[i] * n[3] + b * (1 - n[3]));
};
test('refund thresholds retain existing business meaning and distinguish missing from zero', () => {
  expect(refundRateToken(0)).toBe('ink');
  expect(refundRateToken(.1499)).toBe('ink');
  expect(refundRateToken(.15)).toBe('downSoftText');
  expect(refundRateToken(.25)).toBe('down-900');
  expect(refundRateToken(1.1443)).toBe('down-900');
  for (const value of [null, undefined, '', NaN, Infinity]) expect(refundRateToken(value)).toBe('faint');
});
test('both themes retain AA margin on the actual tinted row; original text color demonstrably fails', () => {
  const { contrast } = contrastLib;
  expect(contrast([0, 0, 0], [255, 255, 255])).toBe(21);
  const darkRow = composite(DARK.downWash, rgb(DARK.panel));
  expect(contrast(rgb(DARK.down), darkRow)).toBeLessThan(4.5);
  for (const theme of [LIGHT, DARK]) {
    expect(contrast(rgb(theme[refundRateToken(.3)]), composite(theme.downWash, rgb(theme.panel)))).toBeGreaterThanOrEqual(4.6);
    expect(contrast(rgb(theme[refundRateToken(.2)]), rgb(theme.panel))).toBeGreaterThanOrEqual(4.6);
  }
});
