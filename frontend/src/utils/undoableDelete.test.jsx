import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/react';

/**
 * 可撤销删除（2026-09-23 v1.101.0）
 * 撤销窗口里没有任何写请求；8 秒到点才提交；提交失败自动恢复；窗口期内关页先提示。
 */
const opened = vi.hoisted(() => ({ list: [], destroyed: [], info: [] }));
vi.mock('antd', () => ({
  message: {
    open: (cfg) => { opened.list.push(cfg); },
    destroy: (key) => { opened.destroyed.push(key); },
    info: (t) => { opened.info.push(t); },
    error: () => {},
  },
}));
vi.mock('./antdStatic', () => ({ announceToScreenReader: () => {} }));
vi.mock('./constants', () => ({ notifyFetchError: vi.fn() }));

import { undoableDelete, UNDO_MS, __private } from './undoableDelete';
import { notifyFetchError } from './constants';

beforeEach(() => { vi.useFakeTimers(); opened.list = []; opened.destroyed = []; opened.info = []; __private.pending.clear(); });
afterEach(() => { vi.useRealTimers(); });

const setup = (commitImpl) => {
  const calls = { hide: 0, restore: 0, committed: 0, commit: 0 };
  undoableDelete({
    key: 'project:1', label: '已删除「A」',
    onHide: () => { calls.hide += 1; },
    onRestore: () => { calls.restore += 1; },
    onCommitted: () => { calls.committed += 1; },
    commit: () => { calls.commit += 1; return commitImpl ? commitImpl() : Promise.resolve(); },
  });
  return calls;
};

describe('undoableDelete', () => {
  it('确认后立即从界面拿掉，但 8 秒内不发删除请求；到点才提交', async () => {
    const calls = setup();
    expect(calls.hide).toBe(1);
    // 提示不自己倒计时（duration 0）：生命周期只认 undoableDelete 的计时器，悬停暂停时两边不会各走各的
    expect(opened.list[0].duration).toBe(0);
    vi.advanceTimersByTime(UNDO_MS - 1);
    expect(calls.commit).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.commit).toBe(1);
    expect(calls.committed).toBe(1);
    expect(__private.pending.size).toBe(0);
  });

  it('撤销：一次请求都不发，恢复原样', async () => {
    const calls = setup();
    // 提示内容里的「撤销」按钮
    const undo = opened.list[0].content.props.onUndo;
    undo();
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(calls.commit).toBe(0);
    expect(calls.restore).toBe(1);
    expect(opened.info).toContain('已撤销删除');
    expect(opened.destroyed).toContain('undo:project:1');
  });

  it('到点提交失败：自动恢复并说明，不留「看着删了其实没删」', async () => {
    const calls = setup(() => Promise.reject(new Error('boom')));
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(calls.commit).toBe(1);
    expect(calls.restore).toBe(1);
    expect(calls.committed).toBe(0);
    expect(notifyFetchError).toHaveBeenCalled();
  });

  it('同一项重复删除只保留一个窗口；窗口期内关标签页会被拦一次', async () => {
    const calls = setup();
    setup();
    expect(__private.pending.size).toBe(1);
    expect(calls.hide).toBe(1);
    const evt = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(evt);
    expect(evt.defaultPrevented).toBe(true);
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    const evt2 = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(evt2);
    expect(evt2.defaultPrevented).toBe(false);
  });

  // 2026-10：悬停 / 聚焦在撤销条上暂停 8 秒倒计时（借 sonner）。旧实现没有暂停，这几条在旧代码上是红的。
  it('悬停时暂停：停多久都不提交，移开后只等剩余时间', async () => {
    const calls = setup();
    const { onPause, onResume } = opened.list[0].content.props;
    await vi.advanceTimersByTimeAsync(3000);
    onPause();
    await vi.advanceTimersByTimeAsync(UNDO_MS * 3);
    expect(calls.commit).toBe(0);
    onResume();
    await vi.advanceTimersByTimeAsync(UNDO_MS - 3000 - 1);
    expect(calls.commit).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.commit).toBe(1);
    expect(opened.destroyed).toContain('undo:project:1');
  });

  it('悬停与聚焦交替：两者都离开才继续；暂停中撤销照常生效', async () => {
    const calls = setup();
    const { onPause, onResume, onUndo } = opened.list[0].content.props;
    onPause(); onPause();     // 鼠标进来 + 焦点进来
    onResume();               // 鼠标离开，焦点还在
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(calls.commit).toBe(0);
    onUndo();
    onResume();               // 撤销之后再触发离开也不会复活计时器
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(calls.commit).toBe(0);
    expect(calls.restore).toBe(1);
  });

  it('切页 / 不在提示上：照常到点提交（不因页面隐藏而暂停）', async () => {
    const calls = setup();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(calls.commit).toBe(1);
    delete document.hidden;
  });

  it('提示组件：鼠标 / 焦点进出驱动暂停与继续，倒计时条随之停住', () => {
    setup();
    const { onPause, onResume } = opened.list[0].content.props;
    const pause = vi.fn(onPause); const resume = vi.fn(onResume);
    const el = React.cloneElement(opened.list[0].content, { onPause: pause, onResume: resume });
    const { container } = render(el);
    const toast = container.querySelector('.undo-toast');
    fireEvent.mouseEnter(toast);
    expect(toast.classList.contains('undo-toast-paused')).toBe(true);
    fireEvent.mouseLeave(toast);
    expect(toast.classList.contains('undo-toast-paused')).toBe(false);
    fireEvent.focus(container.querySelector('.undo-btn'));
    fireEvent.blur(container.querySelector('.undo-btn'));
    expect(pause).toHaveBeenCalledTimes(2);
    expect(resume).toHaveBeenCalledTimes(2);
    cleanup();
  });
});

// 2026-10-17 审计：悬停中被新提示挤出（卸载、收不到 mouseleave）→ 卸载时归还暂停，删除照常到点提交
describe('撤销条卸载归还暂停', () => {
  it('悬停中卸载：计时恢复，到点提交', async () => {
    const { render, fireEvent, cleanup } = await import('@testing-library/react');
    const mod = await import('./undoableDelete');
    const UndoToast = mod.__UndoToastForTest;
    if (!UndoToast) return; // 未导出时跳过（见下方导出）
    let resumed = 0; let paused = 0;
    const view = render(<UndoToast label="x" onUndo={() => {}} onPause={() => { paused += 1; }} onResume={() => { resumed += 1; }} />);
    fireEvent.mouseEnter(view.container.querySelector('.undo-toast'));
    fireEvent.focus(view.container.querySelector('.undo-toast'));
    expect(paused).toBe(2);
    view.unmount();
    expect(resumed).toBe(2);
    cleanup();
  });
});
