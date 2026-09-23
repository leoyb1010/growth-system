import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { appTheme, appThemeDark, MOTION } from './index';

/**
 * antd 动效令牌（2026-09-23 v1.101.0）
 * 旧：theme 里没有任何 motion 令牌，antd 走 100/200/300ms + EaseOutBack 过冲。
 */
describe('antd 动效与全站令牌同源', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '../index.css'), 'utf8');
  const cssVar = (name) => css.match(new RegExp(`--${name}:\\s*([^;]+);`))[1].trim();

  it('时长档与缓动逐字等于 index.css', () => {
    expect(MOTION.ease).toBe(cssVar('ease'));
    expect(MOTION.fast).toBe(`${Number(cssVar('t-fast').replace('ms', '')) / 1000}s`);
    expect(MOTION.mid).toBe(`${Number(cssVar('t-base').replace('ms', '')) / 1000}s`);
    expect(MOTION.slow).toBe(`${Number(cssVar('t-slow').replace('ms', '')) / 1000}s`);
  });

  it('浅深两套主题都没有任何过冲缓动', () => {
    for (const theme of [appTheme, appThemeDark]) {
      const t = theme.token;
      expect(t.motionDurationFast).toBe(MOTION.fast);
      expect(t.motionDurationMid).toBe(MOTION.mid);
      expect(t.motionDurationSlow).toBe(MOTION.slow);
      for (const key of ['motionEaseOut', 'motionEaseInOut', 'motionEaseOutBack', 'motionEaseInBack', 'motionEaseInQuint', 'motionEaseOutQuint', 'motionEaseOutCirc', 'motionEaseInOutCirc']) {
        expect(t[key], key).toBe(MOTION.ease);
      }
    }
  });
});
