import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isRefinedRoute } from './refinedScope';
import { NAV_GROUPS } from './navConfig';

/**
 * refined 白名单一致性（2026-10-17 M5）
 * 白名单是手写的：/archives（09-23）、/insights（10 月新页）都漏过，现象是切到该页外壳顶栏 48→42、
 * 侧栏 208→186 跳一下，页内弹层也拿不到 refined 样式。这里把「导航里每一项 + App.js 里每个渲染页面的路由」
 * 都过一遍 isRefinedRoute，新加页面忘了登记就红。
 */
// 明确不需要 refined 的路由（目前没有；要加必须写原因）
const EXEMPT = new Set([]);

function appPageRoutes() {
  const src = fs.readFileSync(path.resolve(__dirname, '../../App.js'), 'utf8');
  const out = [];
  const re = /<Route\s+(?:index\s+)?(?:path="([^"]*)"\s+)?element=\{(<[A-Za-z]+)/g;
  let m;
  while ((m = re.exec(src))) {
    const [, p, el] = m;
    if (el === '<Navigate') continue;   // 重定向不渲染页面
    if (p === '*') continue;
    if (p === '/' || p === undefined) { out.push('/'); continue; }
    const clean = `/${p.replace(/^\//, '').replace(/\/\*$/, '')}`;
    out.push(clean);
    if (p.endsWith('/*')) out.push(`${clean}/sub`);
  }
  return [...new Set(out)];
}

describe('refinedScope 白名单覆盖全部页面', () => {
  it('导航里的每一项都在白名单内', () => {
    const keys = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.key));
    expect(keys.length).toBeGreaterThan(10);
    const missing = keys.filter((k) => !EXEMPT.has(k) && !isRefinedRoute(k));
    expect(missing).toEqual([]);
  });
  it('App.js 里每个渲染页面的路由（含 /cps/* 子路由）都在白名单内', () => {
    const routes = appPageRoutes();
    expect(routes).toContain('/insights');
    expect(routes).toContain('/login');
    const missing = routes.filter((r) => !EXEMPT.has(r) && !isRefinedRoute(r));
    expect(missing).toEqual([]);
  });
});
