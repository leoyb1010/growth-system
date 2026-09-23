import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fmtYuan, fmtSignedYuan, fmtCount, fmtSignedCount, fmtRatioPct, fmtPct, fmtNum, fmtInt, isMissing, DASH } from './format';

/**
 * 数字格式的唯一出处（2026-09-23 v1.101.0）
 * 旧周报导出：「¥12.3 万元」双单位；缺失写成 0 / 0.00%；签约笔数走金额格式成了「3.8 万元单」。
 */
describe('utils/format', () => {
  it('缺失一律「—」，0 是合法值', () => {
    for (const v of [null, undefined, '', NaN, 'abc', true]) {
      expect(isMissing(v)).toBe(true);
      expect(fmtYuan(v)).toBe(DASH);
      expect(fmtCount(v)).toBe(DASH);
      expect(fmtRatioPct(v)).toBe(DASH);
      expect(fmtPct(v)).toBe(DASH);
      expect(fmtSignedYuan(v)).toBe(DASH);
      expect(fmtSignedCount(v)).toBe(DASH);
    }
    expect(fmtYuan(0)).toBe('0 元');
    expect(fmtCount(0)).toBe('0');
    expect(fmtRatioPct(0)).toBe('0.00%');
  });

  it('金额只写一个单位、不拼 ¥', () => {
    expect(fmtYuan(123456)).toBe('12.3 万元');
    expect(fmtYuan(5000)).toBe('5,000 元');
    expect(fmtYuan('-20000')).toBe('-2.0 万元');
    expect(fmtSignedYuan(-500)).toBe('-500 元');
    expect(fmtSignedYuan(15000)).toBe('+1.5 万元');
    expect(fmtYuan(123456)).not.toMatch(/¥/);
  });

  it('计数不带「元」', () => {
    expect(fmtCount(38260)).toBe('3.8 万');
    expect(fmtCount(1234)).toBe('1,234');
    expect(fmtSignedCount(-3)).toBe('-3');
    expect(fmtSignedCount(12)).toBe('+12');
    expect(fmtCount(38260)).not.toMatch(/元/);
  });

  it('比率与百分数分开', () => {
    expect(fmtRatioPct(0.1234)).toBe('12.34%');
    expect(fmtPct(12.34)).toBe('12.3%');
  });

  it('周报导出不再出现「¥ + 万元」双单位与 `|| 0` 缺失写零', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../pages/WeeklyReportPage.js'), 'utf8');
    expect(src).not.toMatch(/¥\$\{/);
    expect(src).not.toMatch(/'¥' \+/);
    expect(src).not.toMatch(/\$\{(?:a|c|aso|cps)\.current\?\.[a-z0-9_]+ \|\| 0\}/);
    expect(src).not.toMatch(/fmtCompact\(cps\.current\?\.actual_count\)/);
  });
});

describe('fmtNum / fmtInt（原 7 份本地副本合并）', () => {
  it('与原实现逐字一致：≥100 取整、否则最多 1 位小数；千分位', () => {
    expect(fmtNum(2368.4)).toBe('2,368');
    expect(fmtNum(99.94)).toBe('99.9');
    expect(fmtNum(-150.6)).toBe('-151');
    expect(fmtNum(0)).toBe('0');
    expect(fmtInt(12345.6)).toBe('12,346');
    expect(fmtInt(0)).toBe('0');
  });
  it('缺失一律「—」：原副本只认 null，空串会写成 0、坏值会写成 NaN', () => {
    for (const v of [null, undefined, '', 'abc', NaN, Infinity]) {
      expect(fmtNum(v)).toBe(DASH);
      expect(fmtInt(v)).toBe(DASH);
    }
  });
});
