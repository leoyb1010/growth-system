import React, { useEffect, useState } from 'react';
import { Routes, useLocation } from 'react-router-dom';
import { flushSync } from 'react-dom';

/**
 * 路由切换 crossfade（动效预算 ①）
 * ------------------------------------------------------------------
 * 用 View Transitions API：新旧页面 160ms 交叉淡入淡出，消除切页"闪白"。
 * 做法：Routes 渲染的是 displayLocation 而不是当前 location；location 变化时，
 * 在 document.startViewTransition 的回调里 flushSync 切换 displayLocation，
 * 浏览器就会给新旧两帧做交叉过渡。
 * 不支持的浏览器（或 reduced-motion）直接切换，零成本降级。
 * 只做淡切、不做位移——数据页切页是"换一张纸"，不是"翻页"。
 */
export default function TransitionRoutes({ children }) {
  const location = useLocation();
  const [displayLocation, setDisplayLocation] = useState(location);

  useEffect(() => {
    if (location === displayLocation) return;
    const reduce = typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // 只在路径变化时做过渡；同页只改 query/hash（筛选、页签）不淡切，否则每点一次筛选就闪一下
    const samePath = location.pathname === displayLocation.pathname;
    if (samePath || reduce || typeof document.startViewTransition !== 'function') {
      setDisplayLocation(location);
      return;
    }
    document.startViewTransition(() => {
      flushSync(() => setDisplayLocation(location));
    });
  }, [location, displayLocation]);

  return <Routes location={displayLocation}>{children}</Routes>;
}
