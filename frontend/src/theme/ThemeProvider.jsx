import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { ConfigProvider } from 'antd';
import AntdStaticProvider from '../utils/antdStatic';
import zhCN from 'antd/locale/zh_CN';
import { LIGHT, DARK, tokensToStyle } from './tokens';
import { appTheme, appThemeDark } from './index';

/**
 * 主题上下文
 * ------------------------------------------------------------------
 * 设计稿要求：深色由用户手动切换，**不跟随系统**（经营台常年在明亮办公环境，
 * 跟随系统会让同一块屏幕上的红绿语义在白天/夜间反复跳变）。
 * 令牌统一挂到 <html> 的 inline style 上，子元素一律 var(--x)；
 * 切主题只换这一串，不用 [data-theme=dark] 满仓覆盖。
 */
const ThemeCtx = createContext({ mode: 'light', toggle: () => {} });
export const useTheme = () => useContext(ThemeCtx);

const STORAGE_KEY = 'leobms_theme';

function applyTokens(mode) {
  const tokens = mode === 'dark' ? DARK : LIGHT;
  const el = document.documentElement;
  const style = tokensToStyle(tokens);
  Object.entries(style).forEach(([k, v]) => el.style.setProperty(k, v));
  // 供少数需要按主题分支的场景使用（如 ECharts 主题），不作为样式选择器
  el.setAttribute('data-theme', mode);
  el.style.colorScheme = mode;
}

export function ThemeProvider({ children }) {
  const [mode, setMode] = useState(() => {
    try { return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light'; }
    catch (e) { return 'light'; }
  });

  // 首帧同步应用，避免切换时闪白
  useEffect(() => {
    applyTokens(mode);
    try { localStorage.setItem(STORAGE_KEY, mode); } catch (e) { /* 隐私模式下忽略 */ }
  }, [mode]);

  const value = useMemo(() => ({
    mode,
    toggle: () => setMode((m) => (m === 'dark' ? 'light' : 'dark')),
    setMode,
  }), [mode]);

  return (
    <ThemeCtx.Provider value={value}>
      <ConfigProvider locale={zhCN} theme={mode === 'dark' ? appThemeDark : appTheme}>
        {/* 把 antd 静态 message/Modal/notification 接到带主题上下文的实例上，
            见 utils/antdStatic.jsx —— 247 个调用点一行不改，警告清零、深色正确。 */}
        <AntdStaticProvider>{children}</AntdStaticProvider>
      </ConfigProvider>
    </ThemeCtx.Provider>
  );
}

export default ThemeProvider;
