import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

/**
 * AI 流式的失败收尾闸门（2026-09-02 r7 审计 M-19）
 * ------------------------------------------------------------------
 * 两条必须成立的性质：
 *   ① streamChat 在**任何**结局下都 resolve 并返回结果，isStreaming 回落 false ——
 *      否则上层 loading 没人清，副驾驶输入框永久失能，只能整页刷新；
 *   ② 401 时复用 useAuth 的刷新机制重试一次 —— 裸 fetch 走不到 axios 拦截器，
 *      闲置超过 access token 有效期后提问必 401，是这个卡死最常见的触发路径。
 */
const refreshAccessToken = vi.fn(async () => 'fresh-token');
vi.mock('./useAuth', () => ({
  getAccessToken: () => 'stale-token',
  refreshAccessToken: (...args) => refreshAccessToken(...args),
}));

// eslint-disable-next-line import/first
import useAIStream from './useAIStream';

/** 造一个只读一次的 SSE 响应，避开 jsdom 里 ReadableStream 的可用性差异 */
function sseResponse(chunks, status = 200) {
  let i = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    body: {
      getReader: () => ({
        read: async () => (i < chunks.length
          ? { done: false, value: new TextEncoder().encode(chunks[i++]) }
          : { done: true, value: undefined }),
      }),
    },
  };
}
const evt = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

describe('useAIStream 的收尾契约', () => {
  beforeEach(() => { refreshAccessToken.mockClear(); });
  afterEach(() => { delete global.fetch; });

  it('401 后刷新令牌并重试一次，成功则返回完整内容', async () => {
    const calls = [];
    global.fetch = vi.fn(async (url, init) => {
      calls.push(init.headers.Authorization);
      if (calls.length === 1) return sseResponse([], 401);
      return sseResponse([evt({ type: 'content', text: '本周' }), evt({ type: 'content', text: '达成 92%' }), evt({ type: 'done' })]);
    });

    const { result } = renderHook(() => useAIStream());
    let out;
    await act(async () => { out = await result.current.streamChat('本周怎么样', 'dashboard'); });

    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(['Bearer stale-token', 'Bearer fresh-token']);
    expect(out).toMatchObject({ content: '本周达成 92%', error: null, aborted: false });
    expect(result.current.isStreaming).toBe(false);
  });

  it('刷新也救不回来的 401：返回明确错误态，不再挂着', async () => {
    refreshAccessToken.mockRejectedValueOnce(new Error('refresh failed'));
    global.fetch = vi.fn(async () => sseResponse([], 401));

    const { result } = renderHook(() => useAIStream());
    let out;
    await act(async () => { out = await result.current.streamChat('问题', 'dashboard'); });

    expect(out.content).toBe('');
    expect(out.error).toContain('登录状态已过期');
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.error).toContain('登录状态已过期');
  });

  it('5xx 一个字都没吐出来时也要 resolve 并落回 isStreaming', async () => {
    global.fetch = vi.fn(async () => sseResponse([], 500));

    const { result } = renderHook(() => useAIStream());
    let out;
    await act(async () => { out = await result.current.streamChat('问题', 'dashboard'); });

    expect(out.error).toContain('500');
    expect(result.current.isStreaming).toBe(false);
  });

  it('断网（fetch 直接抛）说人话，不把英文异常甩给用户', async () => {
    global.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });

    const { result } = renderHook(() => useAIStream());
    let out;
    await act(async () => { out = await result.current.streamChat('问题', 'dashboard'); });

    expect(out.error).toBe('连不上服务器，请检查网络');
    expect(result.current.isStreaming).toBe(false);
  });

  it('thinking 事件累积为思考过程，不混入正文，并随结果返回', async () => {
    global.fetch = vi.fn(async () => sseResponse([
      evt({ type: 'thinking', text: '先查指标，' }),
      evt({ type: 'thinking', text: '再下结论。' }),
      evt({ type: 'content', text: '本周达成 92%' }),
      evt({ type: 'done' }),
    ]));

    const { result } = renderHook(() => useAIStream());
    let out;
    await act(async () => { out = await result.current.streamChat('本周怎么样', 'dashboard'); });

    expect(out).toMatchObject({ content: '本周达成 92%', thinking: '先查指标，再下结论。' });
    expect(result.current.thinking).toBe('先查指标，再下结论。');
    expect(result.current.isStreaming).toBe(false);
  });

  it('服务端在流里报错时，已收到的内容与错误一起交回去', async () => {
    global.fetch = vi.fn(async () => sseResponse([
      evt({ type: 'content', text: '正在分析…' }),
      evt({ type: 'error', message: 'AI 模型返回超时' }),
    ]));

    const { result } = renderHook(() => useAIStream());
    let out;
    await act(async () => { out = await result.current.streamChat('问题', 'dashboard'); });

    expect(out.content).toBe('正在分析…');
    expect(out.error).toBe('AI 模型返回超时');
    expect(result.current.isStreaming).toBe(false);
  });
});

describe('多轮问答与查询过程', () => {
  afterEach(() => { delete global.fetch; vi.useRealTimers(); });

  it('按 id 匹配乱序结果，保留引用、追问、核验提示和会话编号', async () => {
    const sources = [{ type: 'project', id: 3, title: '投放' }];
    const messages = Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: String(i) }));
    const events = [
      { type: 'tool_call', id: 'a', name: 'kpi', label: '查询 KPI' },
      { type: 'tool_call', id: 'b', name: 'project', label: '检索项目' },
      { type: 'tool_result', id: 'b', ok: true, summary: '1 个项目' },
      { type: 'tool_result', id: 'a', ok: false, denied: true, summary: '无权限' },
      { type: 'content', text: '结果' },
      { type: 'grounding', removed: 0, flagged: 2 },
      { type: 'done', conversationId: 12, sources, suggestedFollowUps: ['为什么？'], isMock: true },
    ].map(evt).join('');
    global.fetch = vi.fn(async () => sseResponse([events.slice(0, 15), events.slice(15)]));
    const { result } = renderHook(() => useAIStream());
    let out;
    await act(async () => { out = await result.current.streamChat('追问', 'dashboard', {}, { conversationId: 12, messages }); });
    expect(JSON.parse(global.fetch.mock.calls[0][1].body)).toMatchObject({ messages: messages.slice(-6), conversationId: 12 });
    const details = {
      sources, conversationId: 12, isMock: true, followUps: ['为什么？'], grounding: { removed: 0, flagged: 2 },
      toolSteps: [{ id: 'a', status: 'denied', summary: '无权限' }, { id: 'b', status: 'done', summary: '1 个项目' }],
    };
    expect(out).toMatchObject(details);
    expect(result.current).toMatchObject(details);
    global.fetch.mockResolvedValueOnce(sseResponse([evt({ type: 'done', grounding: { flagged: 1 } })]));
    await act(async () => { await result.current.streamChat('新问题', 'dashboard', {}, { messages: [], conversationId: null }); });
    const body = JSON.parse(global.fetch.mock.calls[1][1].body);
    expect(body).not.toHaveProperty('messages');
    expect(body).not.toHaveProperty('conversationId');
    expect(result.current).toMatchObject({ sources: [], followUps: [], toolSteps: [], conversationId: null, grounding: { flagged: 1 } });
  });

  it.each([true, false])('空闲超时和主动停止分别收尾，主动停止=%s', async (stop) => {
    vi.useFakeTimers();
    global.fetch = vi.fn((url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Abort', 'AbortError')));
    }));
    const { result } = renderHook(() => useAIStream());
    let out;
    await act(async () => {
      const request = result.current.streamChat('问题');
      if (stop) result.current.abort();
      else await vi.advanceTimersByTimeAsync(45000);
      out = await request;
    });
    expect(result.current.isStreaming).toBe(false);
    expect(out).toMatchObject({ aborted: stop, error: stop ? null : 'AI 响应超时，请重试' });
  });
});
