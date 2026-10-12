import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';
import { readStored, writeStored, removeStored } from '../utils/browserStorage';
import { invalidateSharedRequests } from '../utils/sharedRequest';

const AuthContext = createContext(null);

const API_BASE = import.meta.env.REACT_APP_API_URL || import.meta.env.VITE_API_URL || '';
let refreshPromise = null;
let accessToken = readStored('token') || null;

function setAccessToken(token) {
  accessToken = token || null;
}

function getAccessToken() {
  return accessToken;
}

// 刷新令牌是 httpOnly cookie，JS 读不到，所以没法直接判断"这个浏览器有没有会话"。
// 用一个不含任何敏感信息的标记代替：登录成功时置位、登出/失效时清除。
// 没有它就说明这台浏览器从没登录过 —— 匿名开 /login 时不必发那次注定 400 的刷新请求。
const SESSION_FLAG = 'hasSession';
function markSession() { try { writeStored(SESSION_FLAG, '1'); } catch { /* 隐私模式 */ } }
function hadSession() {
  try {
    return localStorage.getItem(SESSION_FLAG) === '1'
      || !!localStorage.getItem('user')          // 老版本没有这个标记，别把老用户踢下线
      || !!localStorage.getItem('token')
      || !!localStorage.getItem('refreshToken');
  } catch { return true; }                        // 读不到就按"可能有"处理，宁可多发一次
}

export const SESSION_END_EVENT = 'leobms:session-end';

function clearStoredAuth() {
  setAccessToken(null);
  removeStored('token');
  removeStored('refreshToken');
  removeStored('user');
  try { removeStored(SESSION_FLAG); } catch { /* 隐私模式 */ }
  // 会话结束广播（2026-09-23）：模块级的「上一位账号的东西」要跟着清 ——
  // 待提交的可撤销删除（不能换了账号再用新令牌发出去）、数字滚动的记忆（新账号不该先闪出上一位的主数字）
  try { window.dispatchEvent(new Event(SESSION_END_EVENT)); } catch { /* 非浏览器环境 */ }
}

// 刷新失败的退避表（毫秒）：每档再叠加同量级随机抖动，实际总窗口约 0.25~5s。
// 双 tab 时一次重试就够；三个以上标签同时 bootstrap（浏览器恢复会话）时，
// 两个输家的重试窗口会重叠、再输一次——所以必须多轮且窗口逐轮拉开
// （2026-09-02 r7 审计 M-25：只重试一次时 ≥3 标签仍会互杀）。
const REFRESH_RETRY_DELAYS = [250, 700, 1800];

/**
 * 这次刷新失败，是不是「这份凭证服务端不认了」？
 * 只有服务端明确回了 400/401/403 才算数（/api/auth/refresh 对缺失/无效/过期就是这几档）。
 * 超时、断网、502 一律不算 —— 它们说明「没问上」，不说明「没资格」，
 * 拿它们去 clearStoredAuth 会把全浏览器共享的 hasSession 标记误清掉，
 * 把其它标签页一起踢下线（这正是多标签互杀的放大器）。
 */
function isCredentialFailure(err) {
  const status = err?.__status ?? err?.response?.status ?? 0;
  return status === 400 || status === 401 || status === 403;
}

// 「刚刚有别的标签成功轮转过」的跨标签信号。
// 只靠退避重试的话，真过期的用户也要白等几秒才落到登录页；有了这个标记就能分开处理：
// 竞争失败（近 10s 内有人刚成功轮转）→ 值得多试几轮；真过期（没人成功过）→ 试一次就收手。
// 存的是时间戳，不含任何凭证信息。
const LAST_REFRESH_KEY = 'leobms.lastRefreshAt';
const RACE_WINDOW_MS = 10000;
function markRefreshSuccess() {
  try { writeStored(LAST_REFRESH_KEY, String(Date.now())); } catch (e) { /* 隐私模式 */ }
}
function refreshedRecently() {
  try { return Date.now() - Number(readStored(LAST_REFRESH_KEY) || 0) < RACE_WINDOW_MS; }
  catch (e) { return false; }
}

async function refreshAccessToken() {
  if (!refreshPromise) {
    const attempt = async () => {
      const legacyRefreshToken = readStored('refreshToken');
      // timeout 必须有：刷新请求悬死时，所有排队等它的 401 重试会一起悬死
      const res = await axios.post(
        `${API_BASE}/api/auth/refresh`,
        legacyRefreshToken ? { refreshToken: legacyRefreshToken } : {},
        { withCredentials: true, timeout: 10000 }
      ).then((r) => r.data);
      if (res.code !== 0 || !res.data?.token) {
        // HTTP 200 但业务码非 0：服务端明确否掉了这份凭证，按凭证失效处理，不再重试。
        const err = new Error(res.message || '刷新登录态失败');
        err.__status = 401;
        throw err;
      }
      return res;
    };
    refreshPromise = (async () => {
      // 并发刷新时输家必 401（refresh cookie 全 tab 共享、轮转即撤销）：
      // 此刻 cookie 罐里已是赢家轮转出的新 token，退避后原地重试即可自愈。
      // 真过期的场景只多花几秒，随后照常落到登录页。
      let lastError;
      for (let i = 0; ; i += 1) {
        try {
          const ok = await attempt();
          markRefreshSuccess();   // 给其它标签留下「刚刚有人成功轮转」的信号
          return ok;
        } catch (e) {
          lastError = e;
          // 第 1 次失败一律再试一次（赢家可能还没来得及落地标记）；
          // 之后只有「不是凭证问题（断网/超时/5xx）」或「近 10s 内确有人成功轮转」才继续退避重试。
          // 这样真过期的用户不必白等满一轮，几百毫秒后就干脆地落到登录页。
          const worthRetry = i < REFRESH_RETRY_DELAYS.length
            && (i === 0 || !isCredentialFailure(e) || refreshedRecently());
          if (!worthRetry) break;
          const base = REFRESH_RETRY_DELAYS[i];
          await new Promise((r) => setTimeout(r, base + Math.random() * base));
        }
      }
      throw lastError;
    })().finally(() => { refreshPromise = null; });
  }
  const res = await refreshPromise;
  if (res.code === 0 && res.data?.token) {
    setAccessToken(res.data.token);
    removeStored('token');
    removeStored('refreshToken');
    return res.data.token;
  }
  throw new Error(res.message || '刷新登录态失败');
}

const api = axios.create({
  baseURL: `${API_BASE}/api`,
  timeout: 10000,
  withCredentials: true,
});

// 长任务接口（LLM 生成周报 / puppeteer 截图 / AI / 预测 / Excel 导入）耗时远超普通接口，
// 全局 10s 会误报"网络错误"。这些 URL 命中时放宽到 120s；其余保持 10s；显式传的 timeout 优先。
const LONG_TIMEOUT_MS = 120000;
const LONG_TIMEOUT_PATTERNS = [
  /\/weekly-reports\/generate/,
  /\/weekly-reports\/[^/]+\/(png|pdf|export)/,
  /\/ai\//,
  /\/dashboard\/forecast/,
  /\/cps\/forecast/,
  // 商机雷达：联网检索 + 两次 LLM 提炼，实测 20s 左右（2026-09-15 用户实测超时）
  /\/opportunities\/search/,
  // 主动能力（2026-10）：项目体检开思考 low（实测 6–30s，超时下限 90s）、周度洞察开思考 medium（实测 26s）
  /\/projects\/\d+\/health-check$/,
  /\/insights\/weekly\/run/,
  // 连字符形式也要算数：/cps/channel-import 曾因为旧正则要求 import 独占一个路径段而漏网，
  // 走默认 10s 必超时——后端还在导，前端已报「请求失败」，渠道同事会重传出重复数据
  // （2026-09-02 r7 审计 M-24）。前后各允许 / 或 - 作边界，import-preview 之类同样覆盖。
  /(^|[/-])(import|export)([/-]|$)/,
];

// 请求拦截器：自动附加 Token + 长任务超时分级
api.interceptors.request.use(
  (config) => {
    if (accessToken) {
      config.headers.Authorization = `Bearer ${accessToken}`;
    }
    // 仅在调用方未显式指定 timeout（即仍是默认 10s）时按 URL 放宽，尊重显式覆盖
    const url = config.url || '';
    if ((config.timeout == null || config.timeout === 10000) && LONG_TIMEOUT_PATTERNS.some((re) => re.test(url))) {
      config.timeout = LONG_TIMEOUT_MS;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

/**
 * 传输层失败分类（2026-09-02 r7 审计 M-18）
 * ---------------------------------------------------------------------------
 * 拿不到响应时，axios 只在 error.code / error.message 上留线索
 * （ECONNABORTED + "timeout of 10000ms exceeded" / ERR_NETWORK + "Network Error"）。
 * 老实现把它们统统压成「请求失败」，于是 constants.js 里靠文案正则分流超时/断网的
 * 两个分支成了死代码，用户永远只看到「xx失败：请求失败」——超时该等、断网该查网络，
 * 两件事的下一步动作完全不同，不能混成一句。
 * 这里把结论固化成 __kind 字段，不让下游再去猜英文文案。
 */
const TRANSPORT_TEXT = {
  timeout: '请求超时',
  offline: '连不上服务器',
  canceled: '请求已取消',
  unknown: '请求失败',
};
function classifyTransportError(error) {
  const code = error?.code || '';
  const raw = String(error?.message || '');
  if (code === 'ERR_CANCELED' || error?.name === 'CanceledError' || raw === 'canceled') return 'canceled';
  if (code === 'ECONNABORTED' || code === 'ETIMEDOUT' || /timeout/i.test(raw)) return 'timeout';
  if (code === 'ERR_NETWORK' || /Network Error|Failed to fetch/i.test(raw)) return 'offline';
  return 'unknown';
}

// 响应拦截器：统一处理错误
api.interceptors.response.use(
  (response) => {
    if (String(response.config?.method || 'get').toLowerCase() !== 'get') invalidateSharedRequests();
    return response.data;
  },
  async (error) => {
    const originalRequest = error.config || {};
    if (error.response?.status === 401 && !originalRequest._retry && !originalRequest.url?.includes('/auth/login') && !originalRequest.url?.includes('/auth/refresh')) {
      originalRequest._retry = true;
      try {
        const token = await refreshAccessToken();
        originalRequest.headers = {
          ...(originalRequest.headers || {}),
          Authorization: `Bearer ${token}`,
        };
        return api(originalRequest);
      } catch (refreshError) {
        // 退避重试都用尽了才走到这里。仍要区分两种失败：
        // 只有服务端明确否掉凭证才下线；断网/超时导致的刷新失败保留本地会话，
        // 否则一次地铁进隧道就把所有标签页一起清空（r7 审计 M-25）。
        if (isCredentialFailure(refreshError)) {
          clearStoredAuth();
          window.location.href = '/login';
        }
      }
    }
    if (error.response?.data?.error_type === 'PASSWORD_CHANGE_REQUIRED') {
      window.dispatchEvent(new CustomEvent('password-change-required', {
        detail: { message: error.response.data.message }
      }));
    }
    // SQLITE_READONLY 专用提示：数据库只读时给用户明确的告警
    if (error.response?.data?.error_type === 'DB_READONLY') {
      // 触发全局事件，让 App 层显示告警条
      window.dispatchEvent(new CustomEvent('db-readonly', {
        detail: { message: error.response.data.message }
      }));
    }
    // 把 HTTP 状态一并带给调用方（__status，0 表示压根没拿到响应）。
    // 后端的业务空态与服务端故障在 body 里长得一模一样（都是 code:1），
    // 只丢 body 出去的话，页面只能靠匹配文案来区分空态和 5xx——那很脆，
    // 而把 500 渲染成「还没有数据」是最糟的一类错误：把故障说成没数据。
    // blob/数组等非普通对象保持原样透传，避免破坏导出下载的错误处理。
    const status = error.response?.status ?? 0;
    const data = error.response?.data;
    if (data && typeof data === 'object' && !(data instanceof Blob) && !Array.isArray(data)) {
      return Promise.reject({ ...data, __status: status, __kind: 'http' });
    }
    // blob/数组等非普通对象保持原样透传（导出下载的错误处理依赖它）
    if (data) return Promise.reject(data);
    if (status) {
      // 有响应但 body 不是可读对象（网关 HTML 错误页、空 body）
      return Promise.reject({ message: `服务返回 ${status}`, __status: status, __kind: 'http' });
    }
    // 压根没拿到响应：把 axios 的原始判据带出去，别再抹平成一句「请求失败」
    const kind = classifyTransportError(error);
    return Promise.reject({
      message: TRANSPORT_TEXT[kind],
      __status: 0,
      __kind: kind,
      __code: error?.code || null,
      __rawMessage: String(error?.message || ''),
    });
  }
);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const savedUser = readStored('user');
    if (savedUser) {
      try {
        setUser(JSON.parse(savedUser));
      } catch (err) {
        removeStored('user');
      }
    }

    const bootstrapAuth = async () => {
      try {
        if (!accessToken) {
          // 从没登录过就别发刷新请求：那一次注定 400，只会在匿名用户的
          // 控制台和 Network 里留一条红色噪音，让人以为登录页本身出了问题。
          if (!hadSession()) { setLoading(false); return; }
          await refreshAccessToken();
        }
        const res = await api.get('/auth/me');
        if (res.code === 0) {
          setUser(res.data);
          writeStored('user', JSON.stringify(res.data));
          markSession();
          removeStored('token');
          removeStored('refreshToken');
        }
      } catch (err) {
        // 同上：只有服务端明确否掉凭证才清本地会话。多标签一起恢复会话时，
        // 任何一次网络抖动都清 hasSession 的话，会把其它标签页一并踢下线（r7 审计 M-25）。
        // 网络类失败保留登录态：网络恢复后下一次 401 会自动刷新并续上。
        if (isCredentialFailure(err)) {
          clearStoredAuth();
          setUser(null);
        }
      } finally {
        setLoading(false);
      }
    };

    bootstrapAuth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 注：accessToken, api, refreshAccessToken, clearStoredAuth 均为模块级变量，
  // 在组件生命周期内稳定不变，空依赖数组是有意为之的挂载时一次性初始化。

  // useCallback：稳定引用，避免作为 context value 一部分时每次渲染变新引用触发全树重渲染
  const login = useCallback(async (username, password) => {
    const res = await api.post('/auth/login', { username, password });
    if (res.code === 0) {
      setAccessToken(res.data.token);
      removeStored('token');
      removeStored('refreshToken');
      writeStored('user', JSON.stringify(res.data.user));
      markSession();
      setUser(res.data.user);
    }
    return res;
  }, []);

  const logout = useCallback(() => {
    api.post('/auth/logout').catch(() => {});
    clearStoredAuth();
    // 登出即清掉「稍后再提醒」的会话级静默，下次登录按规则重新判断
    try { sessionStorage.removeItem('leobms.onboardSnoozed'); } catch (e) { /* 忽略 */ }
    setUser(null);
  }, []);

  const role = user?.role || 'dept_staff';
  const roleLevel = user?.roleLevel ?? 2;
  const isAdmin = roleLevel === 0;
  const isDeptManager = roleLevel <= 1;
  const isDeptStaff = roleLevel === 2;

  // useMemo：value 仅在真正相关的状态变化时重建，消除"任意 state 变化→全树重渲染"。
  // api/login/logout 引用稳定，依赖只剩 user 派生量与 loading。
  const contextValue = useMemo(
    () => ({ user, login, logout, isAdmin, isDeptManager, isDeptStaff, role, roleLevel, loading, api }),
    [user, login, logout, isAdmin, isDeptManager, isDeptStaff, role, roleLevel, loading]
  );

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

// refreshAccessToken 一并导出：SSE 流式接口用的是裸 fetch，走不了上面的响应拦截器，
// 401 后必须能复用这里的刷新机制（含并发去重与退避），而不是自己再造一套（r7 审计 M-19）。
export { api, getAccessToken, refreshAccessToken };
