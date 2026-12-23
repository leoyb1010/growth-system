import { useState, useCallback, useRef, useEffect } from 'react';
import { aiRequestContext, resolveAIContext } from './useAIContext';
import { getAccessToken, refreshAccessToken } from './useAuth';

const API_BASE = import.meta.env.VITE_API_URL || '';

// 多久没收到任何数据就判定这条流死了。SSE 没有超时语义，服务端进程挂掉/网关掐断时
// reader.read() 会一直挂着，isStreaming 永远为 true，输入框永久失能（r7 审计 M-19）。
// 45s：推理模型首包最慢约 25s，留够余量又不至于让用户干等两分钟。
const STREAM_IDLE_MS = 45000;

const emptyDetails = () => ({
  toolSteps: [], thinking: '', sources: [], followUps: [], grounding: null, conversationId: null, isMock: false,
});

/** HTTP 状态 → 一句话中文错误态（短，说清是哪一类，用户知道下一步做什么） */
function httpErrorText(status) {
  if (status === 401) return '登录状态已过期，请重新登录';
  if (status === 403) return '你的账号没有 AI 副驾驶权限';
  if (status === 429) return '问得太快了，稍等一下再试';
  if (status >= 500) return `AI 服务出错（${status}），请重试`;
  return `AI 请求失败（${status}）`;
}

/**
 * AI 流式输出 Hook
 * 使用 SSE (Server-Sent Events) 接收流式 AI 响应
 *
 * 契约（2026-09-02 r7 审计 M-19 加固）：
 *   ① streamChat 一定会 resolve，返回 { content, error, aborted }，
 *      **失败路径也返回**——调用方据此收尾，不会出现「没人回调 → loading 永久挂着」。
 *   ② isStreaming 在 finally 里落回 false，任何异常路径都不会卡住输入框。
 *   ③ 401 自动复用 useAuth 的刷新机制重试一次：这里是裸 fetch，走不到 axios 响应拦截器，
 *      闲置超过 access token 有效期后打开副驾驶提问必 401，是这个卡死最常见的触发路径。
 *
 * @returns {{ streamChat: Function, content: string, isStreaming: boolean, error: string|null, abort: Function }}
 */
function useAIStream() {
  const [content, setContent] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState(null);
  const [meta, setStreamMeta] = useState(null);
  const [details, setDetails] = useState(emptyDetails);
  const abortControllerRef = useRef(null);

  useEffect(() => () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  const streamChat = useCallback(async (query, currentPage = 'dashboard', currentObject, options = {}) => {
    abortControllerRef.current?.abort();
    let next = emptyDetails();
    setDetails(next);
    // 重置状态
    setContent('');
    setError(null);
    setStreamMeta(null);
    setIsStreaming(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    let idleTimer = null;
    let timedOut = false;
    const armIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { timedOut = true; controller.abort(); }, STREAM_IDLE_MS);
    };

    // 累计一份本地副本：setContent 是异步的，读不回来；返回值必须给调用方确切内容
    let acc = '';
    let failure = null;
    let aborted = false;
    let rafId = null;
    const current = () => abortControllerRef.current === controller;
    const updateDetails = (patch) => {
      next = { ...next, ...patch };
      if (current()) setDetails(next);
    };

    try {
      // 旧版「问一下」只传两参。取发问当时的地址，重试期间即使切页也使用同一份快照。
      const locationContext = currentObject == null && typeof window !== 'undefined'
        ? resolveAIContext({ pathname: window.location.pathname, search: window.location.search, state: window.history.state?.usr })
        : null;
      const object = currentObject ?? (locationContext?.currentPage === currentPage ? locationContext.currentObject : {});
      const context = aiRequestContext(currentPage, object);
      const body = JSON.stringify({
        query, ...context,
        ...(options?.messages?.length ? { messages: options.messages.slice(-6) } : {}),
        ...(options?.conversationId ? { conversationId: options.conversationId } : {}),
      });

      const doFetch = (token) => fetch(`${API_BASE}/api/ai/chat-stream`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body,
        signal: controller.signal,
      });

      armIdleTimer();
      let token = getAccessToken();
      if (!token) {
        // 刚恢复会话、access token 还没拿到时先换一张，省掉一次注定 401 的往返
        try { token = await refreshAccessToken(); } catch (e) { token = null; }
      }
      let response = await doFetch(token);

      if (response.status === 401) {
        let fresh = null;
        try { fresh = await refreshAccessToken(); } catch (e) { fresh = null; }
        if (fresh) {
          armIdleTimer();
          response = await doFetch(fresh);
        }
      }

      if (!response.ok) {
        const e = new Error(httpErrorText(response.status));
        e.__classified = true;
        throw e;
      }
      if (!response.body) {
        const e = new Error('这个浏览器不支持流式输出，请刷新后重试');
        e.__classified = true;
        throw e;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let sawDone = false;
      const flushContent = () => { rafId = null; if (current()) { setContent(acc); setDetails(next); } };
      const scheduleContent = () => {
        if (typeof requestAnimationFrame === 'function') {
          if (rafId == null) rafId = requestAnimationFrame(flushContent);
        } else {
          setContent(acc);
          setDetails(next);
        }
      };

      while (true) {
        const { done, value } = await reader.read();
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (done) break;
        armIdleTimer();   // 有数据就续命，只有真正停摆才超时

        buffer += decoder.decode(value, { stream: true });

        // 解析 SSE 事件
        const lines = buffer.split('\n');
        buffer = lines.pop() || ''; // 保留不完整的行

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          const data = line.slice(6).trim();
          if (!data) continue;

          try {
            const event = JSON.parse(data);

            switch (event.type) {
              case 'tool_call':
                updateDetails({ toolSteps: [...next.toolSteps, {
                  id: event.id, name: event.name, label: event.label, status: 'running', summary: '',
                }] });
                break;
              case 'tool_result':
                updateDetails({ toolSteps: next.toolSteps.map(step => step.id === event.id
                  ? { ...step, status: event.denied ? 'denied' : (event.ok === false ? 'error' : 'done'), summary: event.summary || '' }
                  : step) });
                break;
              case 'grounding':
                updateDetails({ grounding: { removed: event.removed, flagged: event.flagged } });
                break;
              case 'thinking':
                next = { ...next, thinking: next.thinking + (event.text || '') };
                scheduleContent();
                break;
              case 'content':
                acc += event.text;
                scheduleContent();
                break;
              case 'warning':
                console.warn('[AI Stream Warning]', event.message);
                break;
              case 'done':
                sawDone = true;
                updateDetails({
                  sources: event.sources || [],
                  followUps: event.suggestedFollowUps || [],
                  conversationId: event.conversationId ?? null,
                  grounding: event.grounding ?? next.grounding,
                  isMock: Boolean(event.isMock),
                });
                if (event.model || event.isMock) {
                  setStreamMeta({ model: event.model || null, isFallback: Boolean(event.isFallback), isMock: Boolean(event.isMock) });
                }
                break;
              case 'error':
                failure = event.message || 'AI 流式输出出错';
                break;
              default:
                break;
            }
          } catch (e) {
            // 忽略 JSON 解析错误
          }
        }
      }
      if (!sawDone && !failure) {
        failure = 'AI 输出流提前中断，内容可能不完整，请重试';
      }
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') {
        if (timedOut) failure = 'AI 响应超时，请重试';
        else aborted = true;
      } else if (err?.__classified) {
        failure = err.message;
      } else if (/Failed to fetch|NetworkError|ERR_NETWORK/i.test(String(err?.message || ''))) {
        failure = '连不上服务器，请检查网络';
      } else {
        failure = err?.message || 'AI 请求失败，请重试';
      }
    } finally {
      // 必须在 finally：任何路径都要把流式状态落回去，否则输入框永久失能
      if (idleTimer) clearTimeout(idleTimer);
      if (rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      if (current()) {
        abortControllerRef.current = null;
        setContent(acc);
        setError(failure);
        setIsStreaming(false);
      }
    }

    return { content: acc, error: failure, aborted, ...next };
  }, []);

  const abort = useCallback(() => {
    abortControllerRef.current?.abort();
    setIsStreaming(false);
  }, []);

  return { streamChat, content, isStreaming, error, meta, abort, ...details };
}

export default useAIStream;
