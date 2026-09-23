import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * 过账抽屉的队列边界（2026-09-23 复审）
 *  ① 按 K 回到刚保存过的条目：必须用服务器返回的新版本号再存（旧版用前端时间戳 → 必然 409）
 *  ② 保存最后一条时别的条目还有草稿：不许随弹层一起关掉，切到有草稿的那条
 */
const h = vi.hoisted(() => ({ put: null, info: vi.fn(), success: vi.fn() }));
vi.mock('../../hooks/useAuth', () => ({ api: { put: (...a) => h.put(...a), post: vi.fn(() => Promise.resolve({ code: 0 })) } }));
vi.mock('./PanelModal', () => ({
  default: ({ open, title, subtitle, children, footer }) => (open ? <div><div>{title}</div><div data-testid="sub">{subtitle}</div>{children}{footer}</div> : null),
  useGuardedClose: (_dirty, onClose) => onClose,
}));
vi.mock('antd', () => ({
  Input: { TextArea: ({ value, onChange, placeholder }) => <textarea value={value} onChange={onChange} placeholder={placeholder} /> },
  Slider: () => null,
  message: { success: (...a) => h.success(...a), info: (...a) => h.info(...a), warning: vi.fn(), error: vi.fn() },
}));
import TodayUpdateDrawer from './TodayUpdateDrawer';

const A = { id: 1, name: 'A 项目', progress_pct: 10, status: '进行中', updated_at: 'v1' };
const B = { id: 2, name: 'B 项目', progress_pct: 50, status: '进行中', updated_at: 'w1' };

function Harness({ onSaved, onClose }) {
  const [item, setItem] = useState(A);
  return <TodayUpdateDrawer open item={item} queue={[A, B]} onNext={setItem} onSaved={onSaved} onClose={onClose} />;
}
const typeNote = (text) => fireEvent.change(screen.getByPlaceholderText(/今天推进了什么/), { target: { value: text } });
const press = (key, extra = {}) => act(() => { fireEvent.keyDown(document.body, { key, ...extra }); });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  h.info.mockClear(); h.success.mockClear();
  h.put = vi.fn((url) => Promise.resolve({ code: 0, data: url.includes('/1/') ? { id: 1, progress_pct: 10, status: '进行中', updated_at: 'v2' } : { id: 2, progress_pct: 50, status: '进行中', updated_at: 'w2' } }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

test('① 存完 A 去 B，再按 K 回 A 重存：带服务器的新版本号 v2', async () => {
  const onSaved = vi.fn();
  render(<Harness onSaved={onSaved} onClose={vi.fn()} />);
  typeNote('第一次');
  await act(async () => { fireEvent.click(screen.getByText('保存并下一条')); });
  expect(h.put.mock.calls[0][1].updated_at).toBe('v1');
  expect(onSaved.mock.calls[0][1].updated_at).toBe('v2');
  expect(screen.getByText(/今日更新 · B 项目/)).toBeTruthy();
  press('k');
  expect(screen.getByText(/今日更新 · A 项目/)).toBeTruthy();
  typeNote('第二次');
  await act(async () => { fireEvent.click(screen.getByText('保存并留痕')); });
  expect(h.put.mock.calls[1][1].updated_at).toBe('v2');
});

test('② A 写了草稿按 J 去 B，B 保存并留痕：不关弹层，切回有草稿的 A，草稿还在', async () => {
  const onClose = vi.fn();
  render(<Harness onSaved={vi.fn()} onClose={onClose} />);
  typeNote('A 的草稿');
  fireEvent.blur(screen.getByPlaceholderText(/今天推进了什么/));
  press('j');
  expect(screen.getByText(/今日更新 · B 项目/)).toBeTruthy();
  typeNote('B 的进展');
  await act(async () => { fireEvent.click(screen.getByText('保存并留痕')); });
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByText(/今日更新 · A 项目/)).toBeTruthy();
  expect(screen.getByPlaceholderText(/今天推进了什么/).value).toBe('A 的草稿');
  expect(h.info).toHaveBeenCalledWith(expect.stringMatching(/还有 1 条草稿没保存/));
});
