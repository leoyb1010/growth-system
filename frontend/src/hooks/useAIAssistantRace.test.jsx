import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

// 快速连切两个模式：先发的慢响应后到，不许盖掉新内容、不许把标签页切回旧模式、不许提前关掉加载态
const h = vi.hoisted(() => ({ pending: {} }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 1, role: 'admin' } }), api: { get: vi.fn(), post: vi.fn() } }));
vi.mock('../services/aiService', () => ({
  fetchAIPanel: vi.fn(({ mode }) => new Promise((resolve) => { h.pending[mode] = resolve; })),
  fetchAIAnalyze: vi.fn(), fetchAIBriefing: vi.fn(), fetchAIChat: vi.fn(),
  fetchBadgeSummary: vi.fn(() => Promise.resolve({ code: 0, data: {} })),
}));

import useAIAssistant from './useAIAssistant';

afterEach(() => { h.pending = {}; });

test('后发先至：最终停在后点的模式，旧响应被丢弃', async () => {
  const { result } = renderHook(() => useAIAssistant());
  let pa; let pb;
  act(() => { pa = result.current.loadPanel('today_judgement', '/', null); });
  act(() => { pb = result.current.loadPanel('risk_loop', '/', null); });
  expect(result.current.loading).toBe(true);
  await act(async () => { h.pending.risk_loop({ code: 0, data: { headline: 'B' } }); await pb; });
  expect(result.current.data.headline).toBe('B');
  expect(result.current.activeMode).toBe('risk_loop');
  expect(result.current.loading).toBe(false);
  await act(async () => { h.pending.today_judgement({ code: 0, data: { headline: 'A' } }); await pa; });
  expect(result.current.data.headline).toBe('B');
  expect(result.current.activeMode).toBe('risk_loop');
});

test('先发的慢响应在新请求还没回来时到达：不关掉新请求的加载态', async () => {
  const { result } = renderHook(() => useAIAssistant());
  let pa; let pb;
  act(() => { pa = result.current.loadPanel('today_judgement', '/', null); });
  act(() => { pb = result.current.loadPanel('risk_loop', '/', null); });
  await act(async () => { h.pending.today_judgement({ code: 0, data: { headline: 'A' } }); await pa; });
  expect(result.current.loading).toBe(true);
  expect(result.current.data).toBe(null);
  await act(async () => { h.pending.risk_loop({ code: 0, data: { headline: 'B' } }); await pb; });
  expect(result.current.data.headline).toBe('B');
  expect(result.current.loading).toBe(false);
});

test('面板请求在途时切到自由问答：旧响应回来不把标签页切回去，加载态立即复位', async () => {
  const { result } = renderHook(() => useAIAssistant());
  let pa;
  act(() => { pa = result.current.loadPanel('today_judgement', '/', null); });
  expect(result.current.loading).toBe(true);
  act(() => { result.current.setActiveMode('free_ask'); });
  expect(result.current.activeMode).toBe('free_ask');
  expect(result.current.loading).toBe(false);
  await act(async () => { h.pending.today_judgement({ code: 0, data: { headline: 'A' } }); await pa; });
  expect(result.current.activeMode).toBe('free_ask');
});
