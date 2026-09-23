import { beforeEach, expect, test, vi } from 'vitest';

const antd = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('antd', () => ({ message: { error: antd.error } }));

import { recoverFromConflict } from './conflict';

let state;
const setEditingRecord = (fn) => { state = typeof fn === 'function' ? fn(state) : fn; };
beforeEach(() => { antd.error.mockClear(); state = { id: 3, name: 'x', updated_at: 'old' }; });

test('不是 409 或不在编辑：不接管，照常报错', async () => {
  expect(await recoverFromConflict({ __status: 500 }, { editingRecord: state, setEditingRecord, refetch: vi.fn(), notice: 'n' })).toBe(false);
  expect(await recoverFromConflict({ __status: 409 }, { editingRecord: null, setEditingRecord, refetch: vi.fn(), notice: 'n' })).toBe(false);
  expect(await recoverFromConflict(null, { editingRecord: state, setEditingRecord, refetch: vi.fn(), notice: 'n' })).toBe(false);
  expect(antd.error).not.toHaveBeenCalled();
});

test('409：取回最新版本号写回编辑态，表单其它内容不动，并提示', async () => {
  const refetch = vi.fn(() => Promise.resolve({ data: [{ id: 2, updated_at: 'x' }, { id: 3, updated_at: 'new' }] }));
  expect(await recoverFromConflict({ __status: 409 }, { editingRecord: state, setEditingRecord, refetch, notice: '已被他人修改' })).toBe(true);
  expect(state).toEqual({ id: 3, name: 'x', updated_at: 'new' });
  expect(antd.error).toHaveBeenCalledWith('已被他人修改');
});

test('409 但取最新版本失败：静默，提示照给，不外抛', async () => {
  const refetch = vi.fn(() => Promise.reject(new Error('down')));
  expect(await recoverFromConflict({ __status: 409 }, { editingRecord: state, setEditingRecord, refetch, notice: 'n' })).toBe(true);
  expect(state.updated_at).toBe('old');
  expect(antd.error).toHaveBeenCalledWith('n');
});
