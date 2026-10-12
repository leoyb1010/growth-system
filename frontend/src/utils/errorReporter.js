import { version as appVersion } from '../../package.json';
import { getAccessToken } from '../hooks/useAuth';

/**
 * 前端运行时错误上报（2026-09-23 v1.101.0）—— 后端只写服务日志，见 backend clientErrorController
 * ------------------------------------------------------------------
 * 捕获三类：没人接的 Promise 异常（unhandledrejection）、全局脚本错误（error）、错误边界接住的渲染错误（boundary）。
 * 节制：每页最多 5 条；同一条 60 秒内只报一次；没登录不报；
 * 噪音不报：ResizeObserver 循环、主动取消 / 超时 / 断网的请求（各自页面已有提示）、
 * 分包加载失败（发版后的正常现象，已有自动刷新与错误边界兜底）、跨域脚本的「Script error.」（拿不到任何细节）。
 * 直接 fetch（keepalive），不走 axios 实例：不触发 401 跳登录，也不会「上报失败 → 再上报」。
 */
const MAX_PER_PAGE = 5;
const DEDUPE_MS = 60 * 1000;
const IGNORE = /ResizeObserver loop|AbortError|CanceledError|^canceled$|Network Error|timeout of \d+ms exceeded|请求超时|连不上服务器|请求已取消|^请求失败$|dynamically imported module|Loading chunk|ChunkLoadError|Importing a module script failed|^Script error\.?$/i;

// 浏览器扩展注入脚本抛的错与本系统无关：堆栈（无堆栈时看文本）里第一个 URL 是扩展协议就不报。
// 与后端 clientErrorController.isExtensionError 同一口径。
const EXTENSION_SCHEME = /^(?:chrome|moz|safari|safari-web|ms-browser)-extension$/i;
function isExtensionError(message, stack) {
  const first = /([a-z][a-z0-9+.-]*):\/\//i.exec(stack || message || '');
  return !!first && EXTENSION_SCHEME.test(first[1]);
}

let sent = 0;
const recent = new Map();

function textOf(err) {
  if (err == null) return '';
  if (typeof err === 'string') return err;
  return String(err.message || err.reason || err.statusText || (typeof err.toString === 'function' ? err.toString() : '')) || '';
}

export function reportClientError(kind, err, extra = {}) {
  try {
    // 接口层的失败不报：传输层（超时 / 断网 / 取消）由 useAuth 拦截器打了 __kind，
    // 服务端返回的业务错误带 __status —— 前者是环境噪音，后者服务端日志里已经有了
    if (err && typeof err === 'object' && (err.__kind || err.__status)) return false;
    const message = textOf(err).slice(0, 500);
    const stack = String((err && err.stack) || extra.stack || '').slice(0, 2000);
    if (!message && !stack) return false;
    if (IGNORE.test(message)) return false;
    if (isExtensionError(message, stack)) return false;
    if (sent >= MAX_PER_PAGE) return false;
    const now = Date.now();
    const key = `${kind}:${message}`;
    if (recent.has(key) && now - recent.get(key) < DEDUPE_MS) return false;
    const token = getAccessToken();
    if (!token || typeof fetch !== 'function') return false;
    recent.set(key, now);
    sent += 1;
    fetch('/api/client-errors', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ kind, message, stack, path: `${window.location.pathname}${window.location.search}`.slice(0, 200), version: appVersion }),
    }).catch(() => {});
    return true;
  } catch (e) {
    return false;   // 上报本身绝不能再抛
  }
}

export function installGlobalErrorHandlers() {
  if (typeof window === 'undefined' || window.__leobmsErrorHandlers) return;
  window.__leobmsErrorHandlers = true;
  window.addEventListener('unhandledrejection', (e) => { reportClientError('unhandledrejection', e && e.reason); });
  window.addEventListener('error', (e) => {
    if (!e || (!e.error && !e.message)) return;   // 图片 / 脚本资源加载失败不走这里
    reportClientError('error', e.error || e.message, { stack: e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : '' });
  });
}

export const __private = { reset() { sent = 0; recent.clear(); }, IGNORE, MAX_PER_PAGE, isExtensionError };
