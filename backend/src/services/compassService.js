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
const BASE = (process.env.COMPASS_URL || '').replace(/\/+$/, '');
const USER = process.env.COMPASS_USER || '';
const PASS = process.env.COMPASS_PASSWORD || '';
const TIMEOUT_MS = Number(process.env.COMPASS_TIMEOUT_MS || 20000);

// 会话缓存。罗盘的 cookie 有效期由它自己定，我们只记「拿到的时间」，
// 超过 20 小时主动重登，避免踩在过期边界上反复 401。
let session = { cookie: null, at: 0 };
const SESSION_MAX_AGE_MS = 20 * 3600 * 1000;

class CompassError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function isConfigured() {
  return Boolean(BASE && USER && PASS);
}

/** 只暴露"配没配"，绝不回传凭证本身 */
function configStatus() {
  return {
    url: BASE || null,
    has_credentials: Boolean(USER && PASS),
    ready: isConfigured(),
  };
}

async function request(path, { method = 'GET', body, cookie, timeout = TIMEOUT_MS } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
      redirect: 'manual',
    });
    let json = null;
    try { json = await res.json(); } catch (e) { /* 非 JSON（如报告下载）不解析 */ }
    return { status: res.status, json, setCookie: res.headers.get('set-cookie') };
  } catch (e) {
    if (e.name === 'AbortError') throw new CompassError('COMPASS_TIMEOUT', `商机罗盘 ${timeout / 1000} 秒未响应`, 504);
    throw new CompassError('COMPASS_UNREACHABLE', `连不上商机罗盘：${String(e.message).slice(0, 80)}`, 502);
  } finally {
    clearTimeout(timer);
  }
}

async function login() {
  if (!isConfigured()) {
    throw new CompassError('COMPASS_NOT_CONFIGURED',
      '商机罗盘未配置。需要在后端 .env 里补 COMPASS_USER / COMPASS_PASSWORD（服务账号需在罗盘上自行注册）。', 503);
  }
  const r = await request('/api/auth/login', { method: 'POST', body: { email: USER, password: PASS } });
  if (r.status !== 200 || !r.setCookie) {
    // 有些实现用 username 而不是 email，失败时换个字段再试一次，避免为字段名单独发一版
    const r2 = await request('/api/auth/login', { method: 'POST', body: { username: USER, password: PASS } });
    if (r2.status !== 200 || !r2.setCookie) {
      throw new CompassError('COMPASS_AUTH_FAILED',
        `商机罗盘登录失败（HTTP ${r.status}）。请核对 COMPASS_USER / COMPASS_PASSWORD。`, 502);
    }
    session = { cookie: r2.setCookie.split(';')[0], at: Date.now() };
    return session.cookie;
  }
  session = { cookie: r.setCookie.split(';')[0], at: Date.now() };
  return session.cookie;
}

async function withSession(fn) {
  if (!session.cookie || Date.now() - session.at > SESSION_MAX_AGE_MS) await login();
  let r = await fn(session.cookie);
  // 401/403 一律当会话失效，重登一次再试。只重试一次，避免凭证错时打成死循环。
  if (r.status === 401 || r.status === 403) {
    await login();
    r = await fn(session.cookie);
  }
  return r;
}

/** 罗盘健康与能力（不需要登录，用来在界面上说明"接没接通"） */
let healthCache = null;
let healthPending = null;
const HEALTH_CACHE_MS = 15000;
async function health() {
  if (!BASE) throw new CompassError('COMPASS_NOT_CONFIGURED', '未配置 COMPASS_URL', 503);
  // 状态轮询不应每次等待外部网络；仅短暂缓存公共健康状态，失败不缓存、不返回陈旧成功。
  if (healthCache && Date.now() - healthCache.at < HEALTH_CACHE_MS) return healthCache.value;
  if (healthPending) return healthPending;
  healthPending = (async () => {
    const r = await request('/api/health', { timeout: 8000 });
    if (r.status !== 200 || !r.json) throw new CompassError('COMPASS_UNHEALTHY', `商机罗盘健康检查返回 ${r.status}`, 502);
    healthCache = { value: r.json, at: Date.now() };
    return r.json;
  })();
  try { return await healthPending; } finally { healthPending = null; }
}

/**
 * 发起一次多源扫描（异步任务）。
 * hypothesis 是罗盘的核心入参：一句业务假设，至少 6 个字。
 * profile 六个字段都可空，罗盘内部会从假设里推断。
 */
async function startScan({ hypothesis, profile = {}, projectId }) {
  const h = String(hypothesis || '').trim();
  if (h.length < 6) throw new CompassError('INVALID_HYPOTHESIS', '业务假设至少 6 个字，先把项目目标写清楚再来验证方向。', 400);
  const r = await withSession((cookie) => request('/api/analysis-tasks', {
    method: 'POST',
    cookie,
    body: {
      hypothesis: h.slice(0, 500),
      profile: {
        targetAudience: profile.targetAudience || '',
        coreScenario: profile.coreScenario || '',
        productForm: profile.productForm || '',
        region: profile.region || '中国',
        priceBand: profile.priceBand || '',
        channel: profile.channel || '',
      },
      // 用我们这边的项目 id 做罗盘侧的项目键，同一个项目重复扫描会归到同一条线上
      projectId: projectId ? `growth-${projectId}` : undefined,
    },
  }));
  if (r.status !== 202 && r.status !== 200 && r.status !== 201) {
    const msg = r.json?.error?.message || `商机罗盘返回 HTTP ${r.status}`;
    throw new CompassError(r.json?.error?.code || 'COMPASS_SCAN_FAILED', msg, 502);
  }
  return r.json?.task || null;
}

/** 轮询任务状态 */
async function getTask(taskId) {
  if (!taskId) throw new CompassError('INVALID_TASK', '缺少任务 id', 400);
  const r = await withSession((cookie) => request(`/api/analysis-tasks/${encodeURIComponent(taskId)}`, { cookie }));
  if (r.status !== 200) {
    const msg = r.json?.error?.message || `商机罗盘返回 HTTP ${r.status}`;
    throw new CompassError(r.json?.error?.code || 'COMPASS_TASK_FAILED', msg, r.status === 404 ? 404 : 502);
  }
  return r.json?.task || null;
}

module.exports = { isConfigured, configStatus, health, startScan, getTask, CompassError, _internal: { login } };
