import { describe, expect, it } from 'vitest';
import { fmtMoney, fmtRate, fmtCount } from './cpsFormat';

describe('CPS numeric presentation', () => {
  it.each([null, undefined, '', NaN, Infinity, -Infinity, 'invalid', true, false])(
    'keeps an absent or invalid metric distinct from recorded zero (%s)',
    value => {
      expect(fmtMoney(value)).toBe('—');
      expect(fmtMoney(value, { shortenWan: true })).toBe('—');
      expect(fmtRate(value)).toBe('—');
      expect(fmtCount(value)).toBe('—');
    },
  );

  it('preserves recorded zero, numeric strings, units and requested precision', () => {
    expect(fmtMoney(0)).toBe('0.00');
    expect(fmtRate(0)).toBe('0.00%');
    expect(fmtCount(0)).toBe('0');
    expect(fmtMoney('1234.5')).toBe('1234.50');
    expect(fmtMoney(-25000, { shortenWan: true })).toBe('-2.5万');
    expect(fmtMoney(12.345, { decimals: 1 })).toBe('12.3');
    expect(fmtRate('0.1234')).toBe('12.34%');
    expect(fmtRate(0.125, 1)).toBe('12.5%');
    expect(fmtCount('1234')).toBe('1,234');
  });
});
