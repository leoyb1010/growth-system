import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import CommandPalette from './CommandPalette';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useAuth', () => ({ api: { get } }));
vi.mock('../../hooks/useReducedMotion', () => ({ default: () => true }));

const change = (value) => fireEvent.change(screen.getByRole('combobox'), { target: { value } });
const key = (key, props) => fireEvent.keyDown(screen.getByRole('combobox'), { key, ...props });
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(180); });
const hits = title => ({ code: 0, data: [{ type: 'project', id: 1, title, url: '/projects?focus=1' }] });
beforeEach(() => { vi.useFakeTimers(); get.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

test('防抖期间不能执行上个查询的命中，已取消请求晚到也不能覆盖结果', async () => {
  let resolve;
  get.mockResolvedValueOnce(hits('旧命中')).mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce(hits('新命中'));
  const close = vi.fn();
  render(<CommandPalette open onClose={close} />);
  change('甲'); await flush();
  expect(screen.getByText('旧命中')).toBeTruthy();
  change('乙'); key('Enter');
  expect(screen.queryByText('旧命中')).toBeNull();
  expect(screen.getByRole('status').textContent).toContain('搜索中');
  await flush(); key('Enter');
  expect(close).not.toHaveBeenCalled();
  change('丙');
  expect(get.mock.calls[1][1].signal.aborted).toBe(true);
  await flush();
  await act(async () => resolve(hits('迟到的结果')));
  expect(screen.getByText('新命中')).toBeTruthy();
  expect(screen.queryByText('迟到的结果')).toBeNull();
});

test('输入法选词不会执行命令或关闭，普通 Esc 只关闭一次', () => {
  const close = vi.fn();
  render(<CommandPalette open onClose={close} commands={[{ key: 'foo', label: '本地命令', run: () => '/' }]} />);
  const input = screen.getByRole('combobox');
  fireEvent.compositionStart(input);
  key('Enter'); key('Escape');
  fireEvent.compositionEnd(input);
  key('Enter', { isComposing: true }); key('Escape', { keyCode: 229 });
  expect(close).not.toHaveBeenCalled();
  key('Escape');
  expect(close).toHaveBeenCalledOnce();
});

test('业务错误显示可聚焦的重试按钮并保留本地命令', async () => {
  get.mockResolvedValueOnce({ code: 1 }).mockResolvedValueOnce(hits('命中'));
  render(<CommandPalette open onClose={vi.fn()} commands={[{ key: 'foo', label: '本地命令', run: () => '/' }]} />);
  change('本地'); await flush();
  expect(screen.getByText('本地命令')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('搜索失败');
  expect(screen.queryByText('没有匹配的结果')).toBeNull();
  key('Tab');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '重试' }));
  fireEvent.click(document.activeElement); await flush();
  expect(screen.getByText('命中')).toBeTruthy();
  expect(get).toHaveBeenCalledTimes(2);
});
