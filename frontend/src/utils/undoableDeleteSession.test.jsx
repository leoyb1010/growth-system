import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('antd', () => ({ message: { open: vi.fn(), destroy: vi.fn(), info: vi.fn() } }));
vi.mock('./constants', () => ({ notifyFetchError: vi.fn() }));
vi.mock('./antdStatic', () => ({ announceToScreenReader: vi.fn() }));

import { undoableDelete, withoutPending, UNDO_MS, __private } from './undoableDelete';
import { __private as countUp } from '../components/ui/CountUp';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); __private.pending.clear(); });

test('撤销窗口内重新取数：待删的行不会被带回列表', () => {
  undoableDelete({ key: 'kpi:7', label: 'x', commit: vi.fn(() => Promise.resolve()) });
  const rows = [{ id: 6 }, { id: 7 }, { id: 8 }];
  expect(withoutPending(rows, 'kpi').map((r) => r.id)).toEqual([6, 8]);
  expect(withoutPending(rows, 'project').map((r) => r.id)).toEqual([6, 7, 8]);
});

test('会话结束（登出 / 失效）：待提交的删除全部作废，到点也不发请求', async () => {
  const commit = vi.fn(() => Promise.resolve());
  undoableDelete({ key: 'project:3', label: 'x', commit });
  expect(__private.pending.size).toBe(1);
  window.dispatchEvent(new Event('leobms:session-end'));
  expect(__private.pending.size).toBe(0);
  await vi.advanceTimersByTimeAsync(UNDO_MS + 100);
  expect(commit).not.toHaveBeenCalled();
});

test('会话结束：数字滚动的记忆清空，新账号不从上一位的数开始滚', () => {
  countUp.memory.set('hero:gmv', 2368);
  window.dispatchEvent(new Event('leobms:session-end'));
  expect(countUp.memory.size).toBe(0);
});
