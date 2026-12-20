import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import { ConfigProvider } from 'antd';
import AntdStaticProvider from '../utils/antdStatic';
import zhCN from 'antd/locale/zh_CN';
import { LIGHT, DARK, tokensToStyle } from './tokens';
import { appTheme, appThemeDark } from './index';
import { setActiveChartTheme } from './chartColor';

/**
 * 主题上下文
 * ------------------------------------------------------------------
 * 三档偏好（2026-08-29 产品拍板加入「自动」）：
 *   light / dark：手动锁定；auto：跟随系统 prefers-color-scheme，系统切换时实时联动。
 * 早期设计稿写过「不跟随系统」，理由是办公环境下红绿语义随昼夜跳变——现按用户
 * 决策改为可选项：默认仍是 light，选了 auto 才跟随，不强加给所有人。
 * 令牌统一挂到 <html> 的 inline style 上，子元素一律 var(--x)；
 * 切主题只换这一串，不用 [data-theme=dark] 满仓覆盖。
 * 首帧防闪：index.html 里用同源外部脚本 public/theme-boot.js 先落深色令牌
 * （CSP 是 script-src 'self'，内联脚本会被拦，v1.89.0 踩过），与这里的 STORAGE_KEY
 * 及 tokens.js 的 DARK 值契约一致。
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
  const nextMode = mode === 'dark' ? 'dark' : 'light';
  setActiveChartTheme(nextMode);
  if (typeof document === 'undefined' || !document.documentElement) return;
  const tokens = nextMode === 'dark' ? DARK : LIGHT;
  const el = document.documentElement;
  const style = tokensToStyle(tokens);
  Object.entries(style).forEach(([k, v]) => el.style.setProperty(k, v));
  // 供少数需要按主题分支的场景使用（如 ECharts 主题），并在 React 重绘前同步落定
  el.setAttribute('data-theme', nextMode);
  el.style.colorScheme = nextMode;
  // 根节点底色跟随（theme-boot.js 首帧引导只会预落深色令牌；auto 会话内切回浅色时要覆盖掉，
  // 否则橡皮筋过滚动区域会露出残留的深底）。
  // 注意：boot 写的每个变量都是 DARK 的键，这里 setProperty 会逐个覆盖，不会留残值。
  el.style.backgroundColor = tokens.bg;
}

/**
 * 主题切换过渡（2026-09-23 v1.101.0 动效 v3）：新主题从切换按钮处圆形铺开（480ms，View Transitions）。
 * 此前是瞬切，带背景色过渡的元素（按钮 120ms、环廊卡 320ms）慢半拍，新旧颜色混在一起闪一下；
 * 快照过渡下整屏新旧两张图各自完整，不会出现半新半旧。不支持 View Transitions 或开了减弱动态效果时照旧瞬切。
 */
function runThemeTransition(apply, origin) {
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduce || typeof document === 'undefined' || typeof document.startViewTransition !== 'function') { apply(); return; }
  const root = document.documentElement;
  const w = window.innerWidth; const h = window.innerHeight;
  // 没有点击坐标（⌘K 命令、键盘触发）：从右上角主题按钮所在处铺开
  const x = origin && Number.isFinite(origin.x) && origin.x > 0 ? origin.x : w - 90;
  const y = origin && Number.isFinite(origin.y) && origin.y > 0 ? origin.y : 24;
  const r = Math.ceil(Math.hypot(Math.max(x, w - x), Math.max(y, h - y)));
  root.style.setProperty('--vt-x', `${Math.round(x)}px`);
  root.style.setProperty('--vt-y', `${Math.round(y)}px`);
  root.style.setProperty('--vt-r', `${r}px`);
  root.classList.add('vt-theme');
  try {
    const vt = document.startViewTransition(() => { flushSync(apply); });
    const done = () => root.classList.remove('vt-theme');
    vt?.ready?.catch?.(() => {});   // 过渡被中止时只是没有动效，主题已在回调里切好
    if (vt?.finished?.finally) vt.finished.finally(done).catch(() => {}); else done();
  } catch (e) {
    root.classList.remove('vt-theme');
    apply();
  }
}
const originOf = (evt) => (evt && Number.isFinite(evt.clientX) && (evt.clientX || evt.clientY)
  ? { x: evt.clientX, y: evt.clientY } : null);

export function ThemeProvider({ children }) {
  const [pref, setPrefState] = useState(() => {
    try {
      const v = localStorage.getItem(STORAGE_KEY);
      return PREFS.includes(v) ? v : 'light'; // 旧值 light/dark 原样兼容
    } catch (e) { return 'light'; }
  });
  const [mode, setModeState] = useState(() => {
    const initialMode = resolve(pref);
    applyTokens(initialMode);
    return initialMode;
  });

  const setPref = useCallback((nextPref) => {
    const resolvedPref = typeof nextPref === 'function' ? nextPref(pref) : nextPref;
    const nextMode = resolve(resolvedPref);
    applyTokens(nextMode);
    setPrefState(resolvedPref);
    setModeState(nextMode);
  }, [pref]);

  // 偏好变化：解析并应用；auto 档还要挂系统监听，系统切换时实时联动
  useEffect(() => {
    const nextMode = resolve(pref);
    applyTokens(nextMode);
    setModeState(nextMode);
    try { localStorage.setItem(STORAGE_KEY, pref); } catch (e) { /* 隐私模式下忽略 */ }
    if (pref !== 'auto' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => {
      const sysMode = mq.matches ? 'dark' : 'light';
      applyTokens(sysMode);
      setModeState(sysMode);
    };
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, [pref]);

  // 必须是 useLayoutEffect：被动 useEffect 排在浏览器绘制**之后**，
  // 于是「CSS 静态浅色兜底 → 挂载后才写深色令牌」中间会实打实多出一帧浅色翻转
  // （2026-09-02 r7 审计 M-16 实测：DOMContentLoaded 起 body 一直是 #F2F3F4，
  // 约 200ms 后才变深）。useLayoutEffect 在 DOM 变更后、绘制前同步跑，令牌先于像素落地。
  useLayoutEffect(() => { applyTokens(mode); }, [mode]);

  const value = useMemo(() => ({
    mode,           // 实际生效的 light/dark（auto 已解析），图表等消费方只看它
    pref,           // 用户偏好 light/dark/auto，切换按钮的图标与文案看它
    setPref,
    // cycle / toggle 可接收点击事件：新主题从点击处铺开；不传则从右上角主题按钮处铺开
    cycle: (evt) => {
      const next = PREFS[(PREFS.indexOf(pref) + 1) % PREFS.length];
      const nextMode = resolve(next);
      // 实际明暗不变（如 light → auto 且系统也是浅色）就没有可铺开的画面，直接切
      if (nextMode === mode) { setPrefState(next); return; }
      // applyTokens(nextMode) 必须在 setModeState 之前同步执行：flushSync 重绘时 ECharts 直接拿到新主题令牌，无首帧黑底黑字残影
      runThemeTransition(() => {
        applyTokens(nextMode);
        setPrefState(next);
        setModeState(nextMode);
      }, originOf(evt));
    },
    // 兼容旧签名：浅↔深互切（不经过 auto）
    toggle: (evt) => {
      const next = resolve(pref) === 'dark' ? 'light' : 'dark';
      runThemeTransition(() => {
        applyTokens(next);
        setPrefState(next);
        setModeState(next);
      }, originOf(evt));
    },
  }), [mode, pref, setPref]);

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
