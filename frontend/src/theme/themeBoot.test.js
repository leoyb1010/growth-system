import fs from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';
import { DARK, LIGHT } from './tokens';

/**
 * 首帧引导脚本与设计令牌的一致性闸门（2026-09-02 r7 审计 M-16）
 * ------------------------------------------------------------------
 * public/theme-boot.js 必须在 bundle 之前跑（CSP script-src 'self' 只放同源外部脚本），
 * 因此它 import 不了 tokens.js，只能硬抄一份深色值。抄的东西一定会漂移，
 * 所以把「唯一合法副本」这条约定钉在测试里：vitest 是部署门禁的一部分，抄错立刻红。
 *
 * 同时守住第二条约定：boot 只能写 DARK 里真实存在的键。
 * 写 --app-bg / --text-1 这类 index.css 的派生别名会留下永久 inline 值，
 * 用户切回浅色时 applyTokens 覆盖不到它，body 会卡在深色。
 */
const BOOT_PATH = path.resolve(process.cwd(), 'public/theme-boot.js');

function readBootDark() {
  const src = fs.readFileSync(BOOT_PATH, 'utf8');
  const m = src.match(/var\s+BOOT_DARK\s*=\s*(\{[\s\S]*?\});/);
  if (!m) throw new Error('theme-boot.js 里找不到 BOOT_DARK 字面量，首帧引导可能被改坏了');
  // eslint-disable-next-line no-new-func
  return new Function(`return (${m[1]});`)();
}

describe('theme-boot.js 与 tokens.js DARK 保持同步', () => {
  const boot = readBootDark();

  it('至少覆盖决定首屏底色的令牌', () => {
    // --bg 决定 body 底色（--app-bg → --bg），--ink 决定正文墨色（--text-1 → --ink），
    // 少了任何一个都会重新出现「深色首帧闪浅色」。
    expect(Object.keys(boot)).toEqual(expect.arrayContaining(['bg', 'panel', 'ink']));
  });

  it('每个键都存在于 DARK，且值逐字相同', () => {
    Object.entries(boot).forEach(([key, value]) => {
      expect(DARK, `theme-boot.js 写了 tokens.js DARK 里没有的键「${key}」`).toHaveProperty(key);
      expect(value, `theme-boot.js 的 ${key} 与 tokens.js DARK.${key} 不一致`).toBe(DARK[key]);
    });
  });

  it('每个键在 LIGHT 里也有，切回浅色时能被覆盖掉', () => {
    // boot 写的是 documentElement 的 inline style，优先级最高。
    // 只要某个键在 LIGHT 里缺席，applyTokens('light') 就覆盖不到它，
    // 深色引导过的浏览器切成浅色后会残留一块深色（体现为画布或卡片底色对不上）。
    Object.keys(boot).forEach((key) => {
      expect(LIGHT, `LIGHT 缺少 ${key}，切回浅色时 theme-boot 写的深色值将无人覆盖`).toHaveProperty(key);
    });
  });

  it('html 底色用的是 BOOT_DARK.bg 而不是另抄一个字面量', () => {
    const src = fs.readFileSync(BOOT_PATH, 'utf8');
    expect(src).toMatch(/backgroundColor\s*=\s*BOOT_DARK\.bg/);
  });
});
