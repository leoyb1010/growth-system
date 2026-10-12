/**
 * 慢请求日志（2026-10 运维流）
 * ------------------------------------------------------------------
 * 响应耗时超过 SLOW_REQUEST_MS（默认 1000ms）的请求写一行 warn 到服务日志，便于事后定位慢接口。
 *
 * 只记录排障需要的最小字段，且一律不含 PII / 凭证：
 *   · 路径取 req.originalUrl 去掉 ? 之后的部分 —— 查询串里可能有 token（下载链接）、搜索词、人名；
 *   · 能拿到路由模板（/api/projects/:id）时优先用模板，避免把路径参数原样写进日志；
 *   · 用户只记 id，不记用户名 / 姓名 / 邮箱；
 *   · 不记请求体、请求头、IP。
 * 单行 JSON 输出，路径中的换行等控制字符会被 JSON 转义，堵日志注入。
 *
 * SLOW_REQUEST_MS=0 或负数可关闭。
 */
const DEFAULT_SLOW_MS = 1000;
const MAX_PATH_LEN = 200;

function thresholdMs(env = process.env) {
  const raw = env.SLOW_REQUEST_MS;
  if (raw === undefined || raw === '') return DEFAULT_SLOW_MS;
  const n = Number(raw);
  return Number.isFinite(n) ? n : DEFAULT_SLOW_MS;
}

// 路由模板优先（baseUrl + route.path，形如 /api/projects/:id）；拿不到（静态资源、404）或模板是通配
// （SPA 回退 app.get('*')，记成 "*" 没有排障价值）时，退回去掉查询串的实际路径。
function routePath(req) {
  let p = '';
  if (req.route && typeof req.route.path === 'string' && !req.route.path.includes('*')) {
    p = `${req.baseUrl || ''}${req.route.path}`;
  } else {
    p = String(req.originalUrl || req.url || '').split('?')[0].split('#')[0];
  }
  return p.slice(0, MAX_PATH_LEN);
}

function createSlowRequestLogger({ threshold = thresholdMs(), log = (line) => console.warn(line), now = () => process.hrtime.bigint() } = {}) {
  return function slowRequestLog(req, res, next) {
    if (!(threshold > 0)) return next();
    const start = now();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const ms = Number(now() - start) / 1e6;
      if (ms < threshold) return;
      const entry = {
        method: req.method,
        path: routePath(req),
        status: res.statusCode,
        ms: Math.round(ms),
        user: req.user && req.user.id != null ? req.user.id : null,
      };
      // 客户端中途断开（流式接口常见）没有真正的状态码，标出来免得误读成 200
      if (!res.writableFinished) entry.aborted = true;
      try { log(`[slow-request] ${JSON.stringify(entry)}`); } catch (e) { /* 日志本身绝不能影响请求 */ }
    };
    res.once('finish', finish);
    res.once('close', finish);
    return next();
  };
}

module.exports = { createSlowRequestLogger, __private: { thresholdMs, routePath, DEFAULT_SLOW_MS } };
