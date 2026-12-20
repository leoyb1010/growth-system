import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { message } from 'antd';

const put = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useAuth', () => ({ api: { put } }));
vi.mock('./PanelModal', () => ({
  default: ({ open, onClose, dirty, keyboard, closable, children, footer }) => open ? (
    <div data-testid="panel" data-guarded={dirty && !closable && !keyboard}>
      <button onClick={onClose}>模拟关闭</button>{children}{footer}
    </div>
  ) : null,
  useGuardedClose: (_, close) => close,
}));
import TodayUpdateDrawer from './TodayUpdateDrawer';

const a = { id: 1, name: '甲', status: '进行中', updated_at: 'v1' };
const b = { id: 2, name: '乙', status: '进行中', updated_at: 'v2' };
const onClose = vi.fn();
const onSaved = vi.fn();
const note = () => screen.getByPlaceholderText('今天推进了什么、卡在哪');
const enter = value => fireEvent.change(note(), { target: { value } });
const save = () => fireEvent.click(screen.getByText('保存'));
function Queue() {
  const [item, setItem] = useState(a);
  return <TodayUpdateDrawer item={item} queue={[a, b]} onNext={setItem} open onSaved={onSaved} onClose={onClose} />;
}
beforeEach(() => {
  put.mockReset();
  onSaved.mockReset();
  onClose.mockReset();
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
});
afterEach(() => { cleanup(); message.destroy(); });

test('保存期间不能关掉弹窗，完成后切回另一条未保存草稿', async () => {
  let finish;
  put.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  render(<Queue />);
  enter('甲的草稿');
  fireEvent.keyDown(document.body, { key: 'j' });
  enter('乙的草稿');
  save();
  expect(screen.getByTestId('panel').dataset.guarded).toBe('true');
  expect(screen.getByText('取消').disabled).toBe(true);
  fireEvent.click(screen.getByText('模拟关闭'));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => finish({ code: 0, data: { ...b, updated_at: 'v3' } }));
  expect(note().value).toBe('甲的草稿');
  expect(onClose).not.toHaveBeenCalled();
});

test('旧会话响应不能清空新草稿、解锁新保存或关闭新弹窗', async () => {
  const pending = [];
  put.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
  const view = open => <TodayUpdateDrawer item={a} open={open} onSaved={onSaved} onClose={onClose} />;
  const { rerender } = render(view(true));
  enter('第一轮');
  save();
  rerender(view(false));
  rerender(view(true));
  enter('第二轮');
  save();
  await act(async () => pending[0]({ code: 0, data: { updated_at: 'v3' } }));
  expect(note().value).toBe('第二轮');
  expect(screen.getByText('保存中…').disabled).toBe(true);
  expect(onSaved).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => pending[1]({ code: 409, message: '已被他人修改' }));
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(note().value).toBe('第二轮');
});
