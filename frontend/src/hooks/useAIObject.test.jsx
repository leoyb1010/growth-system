import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { resolveAIContext } from './useAIContext';
import useAIStream from './useAIStream';
import useAIAssistant from './useAIAssistant';

const panel = vi.hoisted(() => vi.fn(async () => ({ code: 0, data: {} })));
vi.mock('./useAuth', () => ({
  useAuth: () => ({ user: { role: 'admin', id: 1 } }), getAccessToken: () => 'test', refreshAccessToken: () => 'fresh',
}));
vi.mock('../services/aiService', () => ({ fetchAIPanel: panel }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); panel.mockClear(); });

test('项目深链、详情路由状态与周期可读，非法 ID 和季度不进入上下文', () => {
  const ctx = resolveAIContext({ pathname: '/projects', search: '?focus=12&year=2026&quarter=Q4' });
  expect(ctx.contextLabel).toBe('重点工作 · 项目 #12 · 2026 Q4');
  const state = { aiProject: { projectId: 12, year: 2026, quarter: 'Q4' } };
  expect(resolveAIContext({ pathname: '/projects', state }).currentObject).toEqual(ctx.currentObject);
  const other = resolveAIContext({ pathname: '/insights', search: '?projectId=1x&year=-1&quarter=Q5' });
  expect(other.currentPage).toBe('insights');
  expect(Object.keys(other.currentObject)).toEqual(['weekRange']);
  expect(resolveAIContext({ pathname: '/projects/99' }).currentObject).toMatchObject({ projectId: 99, id: 99 });
});

test('渠道和产品深链兼容两种命名，流式重试始终使用同一份对象', async () => {
  const ctx = resolveAIContext({ pathname: '/cps', search: '?channel_ids=8&productId=2&year=2026' });
  expect(ctx.currentObject).toMatchObject({ channelId: 8, productId: 2, year: 2026 });
  const fetch = vi.fn().mockResolvedValueOnce({ status: 401 }).mockResolvedValueOnce({
    ok: true, status: 200, body: { getReader: () => ({ read: async () => ({ done: true }) }) },
  });
  vi.stubGlobal('fetch', fetch);
  const { result } = renderHook(() => useAIStream());
  await act(async () => { await result.current.streamChat('当前渠道呢', ctx.currentPage, ctx.currentObject); });
  const bodies = fetch.mock.calls.map(([, request]) => JSON.parse(request.body));
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toEqual(bodies[1]);
  expect(bodies[0]).toMatchObject({ currentPage: 'dashboard', currentObject: { page: 'cps', ...ctx.currentObject } });
});

test('切模式只改状态，面板由 loadPanel 单独触发', async () => {
  const { result } = renderHook(() => useAIAssistant());
  act(() => result.current.setMode('risk_closure'));
  expect(result.current.activeMode).toBe('risk_closure');
  expect(panel).not.toHaveBeenCalled();
  await act(async () => {
    const load = () => result.current.loadPanel('risk_closure', 'aso', { productId: 3 });
    await Promise.all([load(), load()]);
  });
  expect(panel).toHaveBeenCalledExactlyOnceWith({ mode: 'risk_closure', currentPage: 'dashboard', currentObject: { page: 'aso', productId: 3 } });
});
