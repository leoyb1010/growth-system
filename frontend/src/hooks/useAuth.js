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

function clearStoredAuth() {
  setAccessToken(null);
  localStorage.removeItem('token');
  localStorage.removeItem('refreshToken');
  localStorage.removeItem('user');
}

async function refreshAccessToken() {
  if (!refreshPromise) {
    const legacyRefreshToken = localStorage.getItem('refreshToken');
    refreshPromise = axios.post(
      `${API_BASE}/api/auth/refresh`,
      legacyRefreshToken ? { refreshToken: legacyRefreshToken } : {},
      { withCredentials: true }
    )
      .then((res) => res.data)
      .finally(() => { refreshPromise = null; });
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
    return Promise.reject(error.response?.data || { message: '请求失败' });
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
          await refreshAccessToken();
        }
        const res = await api.get('/auth/me');
        if (res.code === 0) {
          setUser(res.data);
          localStorage.setItem('user', JSON.stringify(res.data));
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
