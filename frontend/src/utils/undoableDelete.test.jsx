import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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
    expect(opened.list[0].duration).toBe(UNDO_MS / 1000);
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
});
