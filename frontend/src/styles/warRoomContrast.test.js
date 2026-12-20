import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { LIGHT, DARK } from '../theme/tokens';

/**
 * 作战室标签双主题 WCAG AA 对比度守卫（R2-2）
 * 直接解析 warRoom.css 中的实际令牌声明，避免测试与样式表漂移。
 */

function parseColor(str) {
  const s = String(str || '').trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
    return [
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
      1,
    ];
  }
  const m = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (!m) throw new Error(`Unsupported color format: ${s}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function compositeOver(fg, bg) {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
    1,
  ];
}

function relativeLuminance([r, g, b]) {
  const lin = [r, g, b].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1);
  const l2 = relativeLuminance(c2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractTokenName(val) {
  const m = String(val || '').match(/^var\(--([\w-]+)\)$/);
  if (!m) throw new Error(`Expected var(--token), got: ${val}`);
  return m[1];
}

const cssPath = path.resolve(__dirname, 'warRoom.css');
const root = postcss.parse(fs.readFileSync(cssPath, 'utf8'));

function getRuleTokens(selector) {
  const decls = {};
  root.walkRules(selector, (rule) => {
    rule.walkDecls((d) => {
      if (d.prop === 'background-color' || d.prop === 'background') decls.bg = extractTokenName(d.value);
      if (d.prop === 'color') decls.fg = extractTokenName(d.value);
    });
  });
  return decls;
}

const BADGE_SELECTORS = ['.wr-prio-p0', '.wr-prio-p1', '.wr-prio-p2', '.wr-badge-ai', '.wr-badge-rule'];

describe('CpsWarRoomTab 浅底标签双主题 WCAG AA 对比度（>= 4.5:1）', () => {
  for (const [themeName, tokens] of [['LIGHT', LIGHT], ['DARK', DARK]]) {
    for (const state of ['.wr-entry', '.wr-entry:hover']) {
      it(`${themeName} ${state} 入口标题和预览 >= 4.5:1`, () => {
        const bg = parseColor(tokens[getRuleTokens(state).bg]);
        for (const selector of ['.wr-entry', '.wr-entry-preview']) {
          const fg = parseColor(tokens[getRuleTokens(selector).fg]);
          expect(contrastRatio(compositeOver(fg, bg), bg)).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
    for (const surfaceKey of ['panel', 'surface1']) {
      for (const sel of BADGE_SELECTORS) {
        it(`${themeName} on --${surfaceKey}: ${sel} >= 4.5:1`, () => {
          const { bg, fg } = getRuleTokens(sel);
          expect(bg, `${sel} missing background token`).toBeTruthy();
          expect(fg, `${sel} missing color token`).toBeTruthy();
          const baseColor = parseColor(tokens[surfaceKey]);
          const bgColor = compositeOver(parseColor(tokens[bg]), baseColor);
          const fgColor = compositeOver(parseColor(tokens[fg]), bgColor);
          const ratio = contrastRatio(fgColor, bgColor);
          expect(ratio, `${themeName}/${surfaceKey} ${sel} (${fg} on ${bg}) = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        });
      }
    }
  }
});
