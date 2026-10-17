import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import postcss from 'postcss';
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

/**
 * D13 按钮 / 字段全局化守卫：精修层里每条 .ui-control / .ui-field 选择器都必须有一条
 * 不依赖类名、特异度相同的孪生选择器（同一 @media 作用域）。以前只有手工加了类的控件拿到精修样式，
 * 弹层页脚的确定 / 取消、未加类的输入框都退回 antd 默认 —— 这条在旧代码上是红的。
 */
const IN = '.ant-input:not(.ant-input-affix-wrapper > *, .ant-input-group > *)';
const AF = '.ant-input-affix-wrapper:not(.ant-input-group > *)';
const NUM = '.ant-input-number:not(.ant-input-number-affix-wrapper > *, .ant-input-number-group > *)';
const twin = (sel) => sel
  .replace(/\.ui-control\.ant-btn/g, '.ant-btn.ant-btn')
  .replace(/\.ui-field\.ant-input-affix-wrapper/g, AF)
  .replace(/\.ui-field\.ant-input-number/g, NUM)
  .replace(/\.ui-field\.ant-input(?![\w-])/g, IN)
  .replace(/\.ui-field\.ant-picker/g, '.ant-picker.ant-picker')
  .replace(/\.ui-field\.ant-select/g, '.ant-select.ant-select');
describe('D13：精修控件样式不再依赖 ui-control / ui-field', () => {
  const sheets = { 'styles/refined.css': fs.readFileSync(path.join(__dirname, 'refined.css'), 'utf8'), 'styles/cockpit.css': fs.readFileSync(path.join(__dirname, 'cockpit.css'), 'utf8') };
  it.each(Object.keys(sheets))('%s', (f) => {
    const byCtx = new Map();
    postcss.parse(sheets[f]).walkRules((r) => {
      const ctx = r.parent && r.parent.type === 'atrule' ? `@${r.parent.name} ${r.parent.params}` : '';
      const set = byCtx.get(ctx) || new Set();
      r.selectors.forEach((x) => set.add(x.replace(/\s+/g, ' ').trim()));
      byCtx.set(ctx, set);
    });
    const missing = [];
    for (const [ctx, set] of byCtx) {
      for (const sel of set) {
        if (!/\.ui-control\.ant-btn|\.ui-field\.ant-(input|picker|select)/.test(sel)) continue;
        if (!set.has(twin(sel))) missing.push(`${ctx} ${sel} → 缺 ${twin(sel)}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
