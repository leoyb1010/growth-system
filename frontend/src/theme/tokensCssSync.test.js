import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { LIGHT } from './tokens';

/**
 * 令牌单一出处守卫（2026-10）：index.css 的 :root 颜色兜底段必须与 tokens.js 的 LIGHT 逐键逐值一致，
 * 且只能出现在 @generated-tokens 标记之间（由 scripts/export-tokens.js 生成）。
 * 旧代码里两处手抄、已漏 --up-900 / --down-900 —— 这条在旧代码上是红的。
 */
const css = fs.readFileSync(path.join(__dirname, '..', 'index.css'), 'utf8');
const START = '/* @generated-tokens:start';
const END = '/* @generated-tokens:end */';

describe('tokens.js ↔ index.css :root 生成段', () => {
  it('有且只有一段生成区块', () => {
    expect(css.split(START).length - 1).toBe(1);
    expect(css.split(END).length - 1).toBe(1);
  });
  const block = css.slice(css.indexOf(START), css.indexOf(END));
  const decls = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  it('键集合与 LIGHT 完全一致（含 --up-900 / --down-900）', () => {
    expect(Object.keys(decls).sort()).toEqual(Object.keys(LIGHT).sort());
  });
  it('每个值与 LIGHT 逐字一致', () => {
    for (const [k, v] of Object.entries(LIGHT)) expect([k, decls[k]]).toEqual([k, v]);
  });
  it('颜色令牌不在生成段之外另抄一份', () => {
    const outside = css.slice(0, css.indexOf(START)) + css.slice(css.indexOf(END));
    const root = outside.slice(outside.indexOf(':root {'), outside.indexOf('}', outside.indexOf(':root {')));
    const dup = Object.keys(LIGHT).filter((k) => new RegExp(`--${k}:`).test(root));
    expect(dup).toEqual([]);
  });
});
