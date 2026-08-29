import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import axios from 'axios';

const AuthContext = createContext(null);

const API_BASE = import.meta.env.REACT_APP_API_URL || import.meta.env.VITE_API_URL || '';
let refreshPromise = null;
let accessToken = localStorage.getItem('token') || null;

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
function markSession() { try { localStorage.setItem(SESSION_FLAG, '1'); } catch { /* 隐私模式 */ } }
function hadSession() {
  try {
    return localStorage.getItem(SESSION_FLAG) === '1'
      || !!localStorage.getItem('user')          // 老版本没有这个标记，别把老用户踢下线
      || !!localStorage.getItem('token')
      || !!localStorage.getItem('refreshToken');
  } catch { return true; }                        // 读不到就按"可能有"处理，宁可多发一次
}

function clearStoredAuth() {
  setAccessToken(null);
  localStorage.removeItem('token');
  localStorage.removeItem('refreshToken');
  localStorage.removeItem('user');
  try { localStorage.removeItem(SESSION_FLAG); } catch { /* 隐私模式 */ }
}

async function refreshAccessToken() {
  if (!refreshPromise) {
    const attempt = async () => {
      const legacyRefreshToken = localStorage.getItem('refreshToken');
      // timeout 必须有：刷新请求悬死时，所有排队等它的 401 重试会一起悬死
      const res = await axios.post(
        `${API_BASE}/api/auth/refresh`,
        legacyRefreshToken ? { refreshToken: legacyRefreshToken } : {},
        { withCredentials: true, timeout: 10000 }
      ).then((r) => r.data);
      if (res.code !== 0 || !res.data?.token) throw new Error(res.message || '刷新登录态失败');
      return res;
    };
    refreshPromise = (async () => {
      try {
        return await attempt();
      } catch (e) {
        // 双 tab 并发刷新时输家必 401（refresh cookie 全 tab 共享、轮转即撤销）：
        // 此刻 cookie 罐里已是赢家轮转出的新 token，稍等后原地重试一次即可自愈，
        // 不能一次失败就清掉全浏览器共享的会话标记（2026-08-29 审计 S-5）。
        // 真过期的场景重试只多花几百毫秒，随后照常落到登录页。
        await new Promise((r) => setTimeout(r, 300 + Math.random() * 400));
        return await attempt();
      }
    })().finally(() => { refreshPromise = null; });
  }
  const res = await refreshPromise;
  if (res.code === 0 && res.data?.token) {
    setAccessToken(res.data.token);
    localStorage.removeItem('token');
    localStorage.removeItem('refreshToken');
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
  /\/(import|export)(\/|$)/,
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

// 响应拦截器：统一处理错误
api.interceptors.response.use(
  (response) => response.data,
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
        // fall through to clear local auth state
      }
      clearStoredAuth();
      window.location.href = '/login';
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
      return Promise.reject({ ...data, __status: status });
    }
    return Promise.reject(data || { message: '请求失败', __status: status });
  }
);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const savedUser = localStorage.getItem('user');
    if (savedUser) {
      try {
        setUser(JSON.parse(savedUser));
      } catch (err) {
        localStorage.removeItem('user');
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
          localStorage.setItem('user', JSON.stringify(res.data));
          markSession();
          localStorage.removeItem('token');
          localStorage.removeItem('refreshToken');
        }
      } catch (err) {
        clearStoredAuth();
        setUser(null);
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
      localStorage.removeItem('token');
      localStorage.removeItem('refreshToken');
      localStorage.setItem('user', JSON.stringify(res.data.user));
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

export { api, getAccessToken };
