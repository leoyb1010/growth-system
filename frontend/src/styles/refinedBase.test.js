import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { isRefinedRoute } from '../components/ui/refinedScope';

/**
 * 精修层收编守卫（2026-10）：精修样式不得再依赖 .ui-refined 类 / 路由白名单。
 * 旧实现里 /insights 漏在白名单外，进页时顶栏 48→42、侧栏 208→186 —— 这条在旧代码上是红的。
 */
const SHEETS = ['index.css', 'styles/shell.css', 'styles/refined.css', 'styles/cockpit.css', 'styles/insights.css'];
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('精修层是基础层', () => {
  it.each(SHEETS)('%s 的选择器不再以 .ui-refined 开关', (f) => {
    expect(read(f)).not.toMatch(/\.ui-refined\b/);
  });
  it('任何路由都按精修版呈现（含曾漏掉的 /insights 与将来的新页面）', () => {
    for (const p of ['/', '/insights', '/archives', '/some-new-page']) expect(isRefinedRoute(p)).toBe(true);
  });
});
