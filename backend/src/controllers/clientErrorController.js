/**
 * 前端运行时错误上报（2026-09-23 v1.101.0）
 * ------------------------------------------------------------------
 * 线上页面崩了，此前只能等用户来说（v1.98.0 主控台白屏就是这么发现的）。
 * 前端把「未处理的 Promise 异常 / 全局脚本错误 / 错误边界接住的渲染错误」报上来，这里只写服务日志：
 *   · 不入库：够排障用，不给库里再添一张只增表；
 *   · 必须登录 + 按人限流（路由层）；前端自己也去重、每页最多报 5 条；
 *   · 每个字段都截断，整条 JSON 序列化后单行输出 —— 换行和控制字符都被转义，堵日志注入。
 */
const KINDS = new Set(['error', 'unhandledrejection', 'boundary']);
const clip = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');

// 浏览器扩展注入的脚本报错（翻译/广告拦截/密码管理器等）与本系统无关，却会经全局 error 钩子混进来，
// 把真正的崩溃淹没。判定口径：堆栈（没有堆栈时看报错文本）里**第一个**出现的 URL 是扩展协议 —— 即错误
// 抛自扩展脚本；我们自己的代码先出现在堆栈里时照常记录（扩展只是调用链上的一环，仍可能是我方 bug）。
// 前端 utils/errorReporter.js 也按同一口径先过滤一遍，这里兜底旧版本前端与直接调用。
const EXTENSION_SCHEME = /^(?:chrome|moz|safari|safari-web|ms-browser)-extension$/i;
function isExtensionError(message, stack) {
  const first = /([a-z][a-z0-9+.-]*):\/\//i.exec(stack || message || '');
  return !!first && EXTENSION_SCHEME.test(first[1]);
}

function report(req, res) {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const entry = {
    kind: KINDS.has(b.kind) ? b.kind : 'error',
    message: clip(b.message, 500),
    stack: clip(b.stack, 2000),
    path: clip(b.path, 200),
    version: clip(b.version, 20),
    user: req.user && req.user.id != null ? req.user.id : null,
    role: req.user ? req.user.role || null : null,
  };
  if (isExtensionError(entry.message, entry.stack)) return res.status(204).end();
  if (entry.message || entry.stack) console.warn('[client-error]', JSON.stringify(entry));
  return res.status(204).end();
}

module.exports = { report, __private: { KINDS, clip, isExtensionError } };
