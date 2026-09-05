import { useEffect, useState } from 'react';

/**
 * 系统「减弱动态效果」偏好
 * ------------------------------------------------------------------
 * CSS 动画由 index.css 的通配规则一刀切降级；但 JS 驱动的动画（rAF 缓动、自动轮播、
 * 数字滚动）CSS 管不到，需要组件自己问一句。偏好在会话内切换时实时联动。
 */
export default function useReducedMotion() {
  const query = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)') : null);
  const [reduce, setReduce] = useState(() => !!query()?.matches);
  useEffect(() => {
    const mq = query();
    if (!mq) return undefined;
    const sync = () => setReduce(!!mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);
  return reduce;
}
