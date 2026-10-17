/**
 * 外部心跳（healthchecks.io 风格）：定时任务开始 / 成功 / 失败各 ping 一次，接收端在生产机之外。
 *   地址：${HEARTBEAT_BASE_URL}/${HEARTBEAT_SLUG_PREFIX}${slug}        成功
 *         ${HEARTBEAT_BASE_URL}/${HEARTBEAT_SLUG_PREFIX}${slug}/start  开始
 *         ${HEARTBEAT_BASE_URL}/${HEARTBEAT_SLUG_PREFIX}${slug}/fail   失败
 * 约束：
 *   · 未配置 HEARTBEAT_BASE_URL（或 AUDIT_MODE=1 隔离验收）时完全 no-op，不发任何请求；
 *   · 5 秒超时、绝不抛错、返回 Promise<boolean>，调用方可以不 await（不阻塞业务）；
 *   · 不带请求体：错误文本可能含业务数据，不外发到第三方，排障看 scheduled_runs.last_error。
 * 出站走 Node 自带 fetch（不读代理环境变量，pm2 进程本也不带代理）。ClashX 若开增强 / TUN 模式，
 * 需由用户在规则里给心跳域名加 DIRECT（与 runner 假死同一个坑），否则可能误报。
 * shell 端同一套地址规则在 backend/scripts/heartbeat.sh，改一边要同步另一边。
 */
const TIMEOUT_MS = 5000;
const SLUG_RE = /^[A-Za-z0-9_-]{1,80}$/;

function baseUrl() {
  const raw = String(process.env.HEARTBEAT_BASE_URL || '').trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return '';
  return raw.replace(/\/+$/, '');
}

function enabled() {
  return process.env.AUDIT_MODE !== '1' && Boolean(baseUrl());
}

/** slug → 完整地址；不合法或未配置返回 '' */
function urlFor(slug, kind = 'success') {
  const base = baseUrl();
  if (!base) return '';
  const full = `${String(process.env.HEARTBEAT_SLUG_PREFIX || '').trim()}${slug || ''}`;
  if (!SLUG_RE.test(full)) return '';
  const suffix = kind === 'start' ? '/start' : kind === 'fail' ? '/fail' : '';
  return `${base}/${full}${suffix}`;
}

async function ping(slug, kind = 'success') {
  try {
    if (!enabled()) return false;
    const url = urlFor(slug, kind);
    if (!url) return false;
    const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok;
  } catch (_) {
    return false;
  }
}

module.exports = {
  ping,
  start: (slug) => ping(slug, 'start'),
  success: (slug) => ping(slug, 'success'),
  fail: (slug) => ping(slug, 'fail'),
  enabled,
  __private: { urlFor, TIMEOUT_MS },
};
