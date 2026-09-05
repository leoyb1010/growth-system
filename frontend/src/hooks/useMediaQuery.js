import { useEffect, useState } from 'react';

/**
 * 媒体查询 → 布尔
 * ------------------------------------------------------------------
 * 用于「同一组件渲染到不同插槽」这类只能由 JS 决定的分支（CSS 只能藏，藏了 DOM 还在、
 * 定时器还在跑）。首帧按当前视口同步取值，不闪。
 */
export default function useMediaQuery(q) {
  const get = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? !!window.matchMedia(q).matches : false);
  const [match, setMatch] = useState(get);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia(q);
    const sync = () => setMatch(!!mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, [q]);
  return match;
}
