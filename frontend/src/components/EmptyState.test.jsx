import React from 'react';
import fs from 'fs';
import path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import EmptyState from './EmptyState';

afterEach(cleanup);

describe('EmptyState：现在是什么 → 为什么 / 下一步 → 动作', () => {
  it('普通空态是 status，失败是 alert；reason 缺省时回落 description', () => {
    const a = render(<EmptyState title="本季还没有录入指标" description="点右上角「新增指标」" />);
    expect(a.getByRole('status').textContent).toContain('点右上角「新增指标」');
    a.unmount();
    const b = render(<EmptyState variant="error" title="没能加载出来" reason="网络超时" />);
    expect(b.getByRole('alert').className).toContain('es-error');
  });
  it('compact / boxed 只换类名；extra 与 children 都能放动作', () => {
    const { container } = render(<EmptyState compact boxed title="t" id="x"><button type="button">重试</button></EmptyState>);
    const el = container.querySelector('#x');
    expect(el.className).toBe('es es-sm es-boxed');
    expect(el.querySelector('.es-extra button').textContent).toBe('重试');
  });
});

/**
 * 收口守卫（2026-10）：antd 的 Empty 组件与 .dl-empty 手写空态不再新增。旧代码里有 43 处 Empty、13 处 dl-empty —— 红。
 * 例外：通知中心（notify 流维护，后续一并收口）。
 */
const SRC = path.join(__dirname, '..');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const ALLOW = new Set(['components/NotificationCenter.js']);
// 拼出来而不是直接写字面量：后端的 JSX 组件声明扫描（uiTokens.test）会把字面量当成一次未导入的使用
const ANTD_EMPTY = new RegExp(`<${'Empty'}[\\s/>]`);
describe('空态收口守卫', () => {
  it('页面与组件不再直接用 antd 的 Empty 组件 / .dl-empty', () => {
    const bad = [];
    for (const f of walk(SRC).filter((x) => /\.(js|jsx)$/.test(x) && !/\.test\./.test(x))) {
      const rel = path.relative(SRC, f);
      if (ALLOW.has(rel)) continue;
      const src = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      if (ANTD_EMPTY.test(src)) bad.push(`${rel}: antd Empty`);
      if (/className="dl-empty"/.test(src)) bad.push(`${rel}: dl-empty`);
    }
    expect(bad).toEqual([]);
  });
});
