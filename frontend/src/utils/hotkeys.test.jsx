import React, { useState } from 'react';
import fs from 'fs';
import path from 'path';
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { render, fireEvent, act, cleanup, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import HotkeyHelp, { openHotkeyHelp } from '../components/ui/HotkeyHelp';
import { registerHotkey, pushScope, dispatchKey, listHotkeys, isLayerOpen, useHotkeys, useHotkeyScope, __private } from './hotkeys';

const key = (init, target = document.body) => {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(e, 'target', { value: target });
  return e;
};

describe('快捷键作用域栈', () => {
  beforeEach(() => { cleanup(); __private.reset(); document.body.innerHTML = ''; });

  it('页面级快捷键：无弹层时响应，弹层可见时自动停用', () => {
    const fn = vi.fn();
    registerHotkey({ keys: '⌥W', desc: '盯盘栏', match: (e) => e.code === 'KeyW' && e.altKey, handler: fn });
    expect(dispatchKey(key({ code: 'KeyW', altKey: true }))).toBe(true);
    const wrap = document.createElement('div');
    wrap.className = 'ant-modal-wrap';
    document.body.appendChild(wrap);
    expect(isLayerOpen()).toBe(true);
    expect(dispatchKey(key({ code: 'KeyW', altKey: true }))).toBe(false);
    wrap.style.display = 'none';   // antd 关闭后的 wrap 留在 DOM 里
    expect(isLayerOpen()).toBe(false);
    expect(dispatchKey(key({ code: 'KeyW', altKey: true }))).toBe(true);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('压栈后只有栈顶作用域的快捷键响应；global 不受影响；弹栈后恢复', () => {
    const page = vi.fn(); const drawer = vi.fn(); const glob = vi.fn();
    registerHotkey({ keys: 'J', desc: 'p', match: (e) => e.key === 'j', handler: page });
    registerHotkey({ keys: 'J', desc: 'd', scope: 'drawer', match: (e) => e.key === 'j', handler: drawer });
    registerHotkey({ keys: '⌘K', desc: 'g', global: true, match: (e) => e.key === 'k' && e.metaKey, handler: glob });
    const pop = pushScope('drawer');
    dispatchKey(key({ key: 'j' }));
    dispatchKey(key({ key: 'k', metaKey: true }));
    expect(drawer).toHaveBeenCalledTimes(1);
    expect(page).not.toHaveBeenCalled();
    expect(glob).toHaveBeenCalledTimes(1);
    pop(); pop();   // 幂等
    dispatchKey(key({ key: 'j' }));
    expect(page).toHaveBeenCalledTimes(1);
    expect(__private.stack).toEqual(['page']);
  });

  it('嵌套弹出顺序乱了也只弹自己', () => {
    const popA = pushScope('a');
    const popB = pushScope('b');
    popA();
    expect(__private.stack.map((s) => s.replace(/#\d+$/, ''))).toEqual(['page', 'b']);
    popB();
    expect(__private.stack).toEqual(['page']);
  });

  it('输入框里不响应单键快捷键，allowInInput 显式放行', () => {
    const single = vi.fn(); const save = vi.fn();
    registerHotkey({ keys: '?', desc: 'help', match: (e) => e.key === '?', handler: single });
    registerHotkey({ keys: '⌘↵', desc: 'save', allowInInput: true, match: (e) => e.key === 'Enter' && e.metaKey, handler: save });
    const input = document.createElement('textarea');
    document.body.appendChild(input);
    dispatchKey(key({ key: '?' }, input));
    dispatchKey(key({ key: 'Enter', metaKey: true }, input));
    expect(single).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('帮助面板数据源：按分组列出、同键去重、注销后消失', () => {
    const off = registerHotkey({ keys: '⌘\\', desc: '侧栏', group: '全局' });
    registerHotkey({ keys: '⌘\\', desc: '侧栏', group: '全局' });
    registerHotkey({ keys: 'J', desc: '下一条', group: '今日更新', scope: 'today' });
    expect(listHotkeys()).toEqual([
      { group: '全局', items: [{ keys: '⌘\\', desc: '侧栏', scope: 'page', global: false }] },
      { group: '今日更新', items: [{ keys: 'J', desc: '下一条', scope: 'today', global: false }] },
    ]);
    off();
    expect(listHotkeys()[0].items).toHaveLength(1);
  });

  it('useHotkeys / useHotkeyScope：随组件挂卸，handler 取最新闭包', () => {
    const seen = [];
    function Probe() {
      const [n, setN] = useState(0);
      const [open, setOpen] = useState(false);
      useHotkeyScope('probe-layer', open);
      useHotkeys([{ keys: 'N', desc: 'n', match: (e) => e.key === 'n', handler: () => { seen.push(n); setN(n + 1); } }]);
      return <button type="button" onClick={() => setOpen((v) => !v)}>toggle</button>;
    }
    const { getByText, unmount } = render(<Probe />);
    act(() => { fireEvent.keyDown(window, { key: 'n' }); });
    act(() => { fireEvent.keyDown(window, { key: 'n' }); });
    expect(seen).toEqual([0, 1]);
    act(() => { fireEvent.click(getByText('toggle')); });   // 压栈：page 作用域失效
    act(() => { fireEvent.keyDown(window, { key: 'n' }); });
    expect(seen).toEqual([0, 1]);
    act(() => { fireEvent.click(getByText('toggle')); });
    act(() => { fireEvent.keyDown(window, { key: 'n' }); });
    expect(seen).toEqual([0, 1, 2]);
    unmount();
    expect(listHotkeys()).toEqual([]);
  });
});

describe('? 键帮助面板', () => {
  beforeAll(async () => { await import('../components/ui/HotkeyHelpPanel'); });
  beforeEach(() => { cleanup(); __private.reset(); });
  it('按 ? 打开居中面板，列出此刻已注册的快捷键；输入框里按 ? 不打开', async () => {
    window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
    function Page() {
      useHotkeys([{ keys: '⌥W', desc: '开关盯盘栏', match: () => false, handler: () => {} }]);
      return <input aria-label="搜索" />;
    }
    render(<MemoryRouter><Page /><HotkeyHelp /></MemoryRouter>);
    act(() => { fireEvent.keyDown(screen.getByLabelText('搜索'), { key: '?' }); });
    expect(document.querySelector('.hk-help')).toBeNull();
    act(() => { fireEvent.keyDown(window, { key: '?' }); });
    expect(await screen.findByText('开关盯盘栏', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByText('打开本面板')).toBeTruthy();
    // 面板开着：压了作用域，页面级快捷键停用
    expect(__private.stack.map((x) => x.replace(/#\d+$/, ''))).toContain('hotkey-help');
  });
  it('命令面板入口 openHotkeyHelp() 也能打开', async () => {
    render(<MemoryRouter><HotkeyHelp /></MemoryRouter>);
    act(() => { openHotkeyHelp(); });
    expect(await screen.findByText('打开本面板', {}, { timeout: 8000 })).toBeTruthy();
  });
});

describe('收口守卫：页面级 keydown 不再各自挂监听', () => {
  // 旧代码里 Layout 与今日更新抽屉各自 addEventListener('keydown')，弹层开着照样响应 —— 这条在旧代码上是红的
  it.each(['components/Layout.js', 'components/ui/TodayUpdateDrawer.jsx'])('%s 走 utils/hotkeys', (file) => {
    const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    expect(src).not.toMatch(/addEventListener\(\s*['"]keydown['"]/);
    expect(src).toMatch(/useHotkeys/);
  });
});
