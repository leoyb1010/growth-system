import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { ConfigProvider } from 'antd';
import AntdStaticProvider from '../utils/antdStatic';
import zhCN from 'antd/locale/zh_CN';
import { LIGHT, DARK, tokensToStyle } from './tokens';
import { appTheme, appThemeDark } from './index';

/**
 * 主题上下文
 * ------------------------------------------------------------------
 * 三档偏好（2026-08-29 产品拍板加入「自动」）：
 *   light / dark：手动锁定；auto：跟随系统 prefers-color-scheme，系统切换时实时联动。
 * 早期设计稿写过「不跟随系统」，理由是办公环境下红绿语义随昼夜跳变——现按用户
 * 决策改为可选项：默认仍是 light，选了 auto 才跟随，不强加给所有人。
 * 令牌统一挂到 <html> 的 inline style 上，子元素一律 var(--x)；
 * 切主题只换这一串，不用 [data-theme=dark] 满仓覆盖。
 * 首帧防闪：index.html 里有一段内联引导脚本先落底色，与这里的 STORAGE_KEY 契约一致。
 */
const ThemeCtx = createContext({ mode: 'light', pref: 'light', cycle: () => {}, toggle: () => {} });
export const useTheme = () => useContext(ThemeCtx);

const STORAGE_KEY = 'leobms_theme';
const PREFS = ['light', 'dark', 'auto'];

const systemDark = () => {
  try { return !!window.matchMedia('(prefers-color-scheme: dark)').matches; }
  catch (e) { return false; }
};
const resolve = (pref) => (pref === 'auto' ? (systemDark() ? 'dark' : 'light') : pref);

function applyTokens(mode) {
  const tokens = mode === 'dark' ? DARK : LIGHT;
  const el = document.documentElement;
  const style = tokensToStyle(tokens);
  Object.entries(style).forEach(([k, v]) => el.style.setProperty(k, v));
  // 供少数需要按主题分支的场景使用（如 ECharts 主题），不作为样式选择器
  el.setAttribute('data-theme', mode);
  el.style.colorScheme = mode;
  // 根节点底色跟随（index.html 首帧引导只会预落深底色；auto 会话内切回浅色时要覆盖掉，
  // 否则橡皮筋过滚动区域会露出残留的深底）
  el.style.backgroundColor = tokens.bg;
}

export function ThemeProvider({ children }) {
  const [pref, setPref] = useState(() => {
    try {
      const v = localStorage.getItem(STORAGE_KEY);
      return PREFS.includes(v) ? v : 'light'; // 旧值 light/dark 原样兼容
    } catch (e) { return 'light'; }
  });
  const [mode, setModeState] = useState(() => resolve(pref));

  // 偏好变化：解析并应用；auto 档还要挂系统监听，系统切换时实时联动
  useEffect(() => {
    setModeState(resolve(pref));
    try { localStorage.setItem(STORAGE_KEY, pref); } catch (e) { /* 隐私模式下忽略 */ }
    if (pref !== 'auto' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setModeState(mq.matches ? 'dark' : 'light');
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, [pref]);

  // 首帧同步应用，避免切换时闪白
  useEffect(() => { applyTokens(mode); }, [mode]);

  const value = useMemo(() => ({
    mode,           // 实际生效的 light/dark（auto 已解析），图表等消费方只看它
    pref,           // 用户偏好 light/dark/auto，切换按钮的图标与文案看它
    setPref,
    cycle: () => setPref((p) => PREFS[(PREFS.indexOf(p) + 1) % PREFS.length]),
    // 兼容旧签名：浅↔深互切（不经过 auto）
    toggle: () => setPref((p) => (resolve(p) === 'dark' ? 'light' : 'dark')),
  }), [mode, pref]);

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
