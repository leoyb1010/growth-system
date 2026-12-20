const crypto = require('node:crypto');
/**
 * 商机罗盘（opportunity-compass）接入
 * ------------------------------------------------------------------
 * 罗盘是另一套独立部署的产品（https://opportunity.leonote.top），能力是：
 * 把一句业务假设拆成六个维度，去公开媒体 / 政策与公共数据 / 研究招聘市场代理
 * 三类信息源做多源扫描，给出带证据出处的评分。
 *
 * 和系统内已有的「延展机会」是两件事，不重复：
 *   · 延展机会（aiOpportunityService）—— 只读**我们自己录进来的**项目文本，
 *     回答「手上这些资产还能往哪儿延展」，不碰外部信息；
 *   · 罗盘 —— 读**外部公开信息源**，回答「这个方向的市场大盘值不值得进」。
 *
 * 鉴权的现实约束：罗盘只有 cookie 会话（POST /api/auth/login 下发 set-cookie），
 * 没有 API Key / Bearer 通道。所以这里用一个服务账号登录并把会话 cookie 缓存在内存里，
 * 过期或被拒时自动重登一次。凭证只从环境变量读，不进代码、不进库、不写日志。
 *
 * 降级原则：罗盘是外部依赖，任何一步失败都不能影响主系统。所有函数要么返回结果，
 * 要么抛出带 code 的错误由路由转成明确文案，绝不让异常冒泡打断请求链。
 */
const DEFAULT_TIMEOUT_MS = Number(process.env.COMPASS_TIMEOUT_MS || 20000);
const HEALTH_TIMEOUT_MS = 800;
const HEALTH_OK_TTL_MS = 60 * 1000;
const HEALTH_FAIL_TTL_MS = 45 * 1000;
const FORCE_COOLDOWN_MS = 15 * 1000;

function getConfig() {
  const base = (process.env.COMPASS_URL || "").replace(/\/+$/, "");
  const user = process.env.COMPASS_USER || "";
  const pass = process.env.COMPASS_PASSWORD || "";
  return {
    base,
    user,
    pass,
    key: crypto.createHash('sha256').update(`${base}|${user ? 1 : 0}|${pass ? 1 : 0}`).digest('hex').slice(0, 16),
  };
}

// 会话缓存。罗盘的 cookie 有效期由它自己定，我们只记「拿到的时间」，
// 超过 20 小时主动重登，避免踩在过期边界上反复 401。
let session = { cookie: null, at: 0, key: null };
const SESSION_MAX_AGE_MS = 20 * 3600 * 1000;

class CompassError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function isConfigured() {
  const { base, user, pass } = getConfig();
  return Boolean(base && user && pass);
}

/** 只暴露"配没配"，绝不回传凭证本身 */
function configStatus() {
  const { base, user, pass } = getConfig();
  return {
    url: base || null,
    has_credentials: Boolean(user && pass),
    ready: Boolean(base && user && pass),
  };
}

async function request(path, { method = "GET", body, cookie, timeout = DEFAULT_TIMEOUT_MS } = {}) {
  const { base } = getConfig();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
      redirect: "manual",
    });
    let json = null;
    try { json = await res.json(); } catch (e) { /* 非 JSON（如报告下载）不解析 */ }
    return { status: res.status, json, setCookie: res.headers.get("set-cookie") };
  } catch (e) {
    if (e.name === "AbortError") throw new CompassError("COMPASS_TIMEOUT", `商机罗盘 ${timeout}ms 内未响应`, 504);
    throw new CompassError("COMPASS_UNREACHABLE", `连不上商机罗盘：${String(e.message).slice(0, 80)}`, 502);
  } finally {
    clearTimeout(timer);
  }
}

async function login() {
  const cfg = getConfig();
  if (!cfg.base || !cfg.user || !cfg.pass) {
    throw new CompassError("COMPASS_NOT_CONFIGURED",
      "商机罗盘未配置。需要在后端 .env 里补 COMPASS_USER / COMPASS_PASSWORD（服务账号需在罗盘上自行注册）。", 503);
  }
  const r = await request("/api/auth/login", { method: "POST", body: { email: cfg.user, password: cfg.pass } });
  if (r.status !== 200 || !r.setCookie) {
    // 有些实现用 username 而不是 email，失败时换个字段再试一次，避免为字段名单独发一版
    const r2 = await request("/api/auth/login", { method: "POST", body: { username: cfg.user, password: cfg.pass } });
    if (r2.status !== 200 || !r2.setCookie) {
      throw new CompassError("COMPASS_AUTH_FAILED",
        `商机罗盘登录失败（HTTP ${r.status}）。请核对 COMPASS_USER / COMPASS_PASSWORD。`, 502);
    }
    session = { cookie: r2.setCookie.split(";")[0], at: Date.now(), key: cfg.key };
    return session.cookie;
  }
  session = { cookie: r.setCookie.split(";")[0], at: Date.now(), key: cfg.key };
  return session.cookie;
}

async function withSession(fn) {
  const cfg = getConfig();
  if (!session.cookie || session.key !== cfg.key || Date.now() - session.at > SESSION_MAX_AGE_MS) await login();
  let r = await fn(session.cookie);
  // 401/403 一律当会话失效，重登一次再试。只重试一次，避免凭证错时打成死循环。
  if (r.status === 401 || r.status === 403) {
    await login();
    r = await fn(session.cookie);
  }
  return r;
}

/**
 * 罗盘健康与能力探测（公共端点，不携带用户会话）：
 * - 成功缓存 60s，失败缓存 45s（阻断外网故障时 1.5s 慢请求风暴）；
 * - 并发 in-flight 去重；
 * - 硬超时 800ms，绝不拖慢业务弹层；
 * - 缓存键含配置指纹（URL + 凭证配置态），切配置立即失效；
 * - force=true 受 15s 冷却限流保护，避免连点打穿外网。
 */
let healthCache = null;
let healthPending = null;
let healthPendingKey = null;
let lastForceAt = -Infinity;

function nowIso(ts) {
  try { return new Date(ts).toISOString(); } catch (e) { return null; }
}

function isCacheFresh(entry, key, now) {
  if (!entry || entry.key !== key) return false;
  const ttl = entry.ok ? HEALTH_OK_TTL_MS : HEALTH_FAIL_TTL_MS;
  return now - entry.at < ttl;
}

async function runHealthProbe({ force = false } = {}) {
  const cfg = getConfig();
  const now = Date.now();
  if (!cfg.base) {
    const err = new CompassError("COMPASS_NOT_CONFIGURED", "未配置 COMPASS_URL", 503);
    return { ok: false, value: null, error: err, checked_at: nowIso(now), cached: false, rate_limited: false };
  }

  const fresh = isCacheFresh(healthCache, cfg.key, now);
  if (fresh) {
    if (!force) {
      return { ...healthCache, cached: true, rate_limited: false };
    }
    if (now - lastForceAt < FORCE_COOLDOWN_MS || now - healthCache.at < FORCE_COOLDOWN_MS) {
      return { ...healthCache, cached: true, rate_limited: true };
    }
  }

  if (healthPending && healthPendingKey === cfg.key) {
    return healthPending;
  }

  if (force) lastForceAt = now;
  const key = cfg.key;
  healthPendingKey = key;
  healthPending = (async () => {
    const checkedTs = Date.now();
    const checked_at = nowIso(checkedTs);
    try {
      const r = await request("/api/health", { timeout: HEALTH_TIMEOUT_MS });
      if (r.status !== 200 || !r.json) {
        const err = new CompassError("COMPASS_UNHEALTHY", `商机罗盘健康检查返回 ${r.status}`, 502);
        const entry = { ok: false, value: null, error: err, at: Date.now(), checked_at, key };
        healthCache = entry;
        return { ...entry, cached: false, rate_limited: false };
      }
      const entry = { ok: true, value: r.json, error: null, at: Date.now(), checked_at, key };
      healthCache = entry;
      return { ...entry, cached: false, rate_limited: false };
    } catch (err) {
      const ce = err instanceof CompassError
        ? err
        : new CompassError("COMPASS_UNREACHABLE", `连不上商机罗盘：${String(err && err.message || err).slice(0, 80)}`, 502);
      // 偶发超时立即反馈给调用方，仅连续两次真实探测超时才升为运维告警。
      const repeatedTimeout = healthCache?.key === key && healthCache.error?.code === "COMPASS_TIMEOUT";
      const entry = { ok: false, value: null, error: ce, at: Date.now(), checked_at, key,
        transient: ce.code === "COMPASS_TIMEOUT" && !repeatedTimeout };
      healthCache = entry;
      return { ...entry, cached: false, rate_limited: false };
    }
  })();

  try {
    return await healthPending;
  } finally {
    if (healthPendingKey === key) {
      healthPending = null;
      healthPendingKey = null;
    }
  }
}

async function health(opts = {}) {
  const res = await runHealthProbe(opts);
  if (!res.ok) {
    const err = new CompassError(res.error.code, res.error.message, res.error.status);
    err.checked_at = res.checked_at;
    err.cached = res.cached;
    err.rate_limited = res.rate_limited;
    throw err;
  }
  return res.value;
}

async function healthProbe(opts = {}) {
  const res = await runHealthProbe(opts);
  if (res.ok) {
    return {
      reachable: true,
      capabilities: res.value?.capabilities || null,
      contract_version: res.value?.contractVersion || null,
      checked_at: res.checked_at,
      cached: res.cached,
      rate_limited: res.rate_limited,
      error: null,
      error_code: null,
    };
  }
  return {
    reachable: false,
    capabilities: null,
    contract_version: null,
    checked_at: res.checked_at,
    cached: res.cached,
    rate_limited: res.rate_limited,
    transient: Boolean(res.transient),
    error: res.error,
    error_code: res.error?.code || "COMPASS_UNREACHABLE",
  };
}

function resetHealthCache() {
  healthCache = null;
  healthPending = null;
  healthPendingKey = null;
  lastForceAt = -Infinity;
}

/**
 * 发起一次多源扫描（异步任务）。
 * hypothesis 是罗盘的核心入参：一句业务假设，至少 6 个字。
 * profile 六个字段都可空，罗盘内部会从假设里推断。
 */
async function startScan({ hypothesis, profile = {}, projectId }) {
  const h = String(hypothesis || "").trim();
  if (h.length < 6) throw new CompassError("INVALID_HYPOTHESIS", "业务假设至少 6 个字，先把项目目标写清楚再来验证方向。", 400);
  const r = await withSession((cookie) => request("/api/analysis-tasks", {
    method: "POST",
    cookie,
    body: {
      hypothesis: h.slice(0, 500),
      profile: {
        targetAudience: profile.targetAudience || "",
        coreScenario: profile.coreScenario || "",
        productForm: profile.productForm || "",
        region: profile.region || "中国",
        priceBand: profile.priceBand || "",
        channel: profile.channel || "",
      },
      // 用我们这边的项目 id 做罗盘侧的项目键，同一个项目重复扫描会归到同一条线上
      projectId: projectId ? `growth-${projectId}` : undefined,
    },
  }));
  if (r.status !== 202 && r.status !== 200 && r.status !== 201) {
    const msg = r.json?.error?.message || `商机罗盘返回 HTTP ${r.status}`;
    throw new CompassError(r.json?.error?.code || "COMPASS_SCAN_FAILED", msg, 502);
  }
  return r.json?.task || null;
}

/** 轮询任务状态 */
async function getTask(taskId) {
  if (!taskId) throw new CompassError("INVALID_TASK", "缺少任务 id", 400);
  const r = await withSession((cookie) => request(`/api/analysis-tasks/${encodeURIComponent(taskId)}`, { cookie }));
  if (r.status !== 200) {
    const msg = r.json?.error?.message || `商机罗盘返回 HTTP ${r.status}`;
    throw new CompassError(r.json?.error?.code || "COMPASS_TASK_FAILED", msg, r.status === 404 ? 404 : 502);
  }
  return r.json?.task || null;
}

module.exports = {
  isConfigured,
  configStatus,
  health,
  healthProbe,
  startScan,
  getTask,
  CompassError,
  _internal: { login, resetHealthCache, getHealthState: () => ({ key: healthCache?.key || null, pending: Boolean(healthPending) }), HEALTH_OK_TTL_MS, HEALTH_FAIL_TTL_MS, HEALTH_TIMEOUT_MS, FORCE_COOLDOWN_MS },
};
