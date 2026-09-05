import React, { useEffect, useRef, useState } from 'react';

/**
 * 数值到位（count-up）
 * ------------------------------------------------------------------
 * 动效预算里的第 ② 种：首屏主数字首次出现 / 数值变化时，320ms 从上一个值滑到新值。
 * 用 tabular-nums 保证宽度不抖；reduced-motion 或非有限值时直接显示终值。
 * 只给主数字用——列表里几十个数字一起跳就是噪音。
 *
 * fromZero（2026-09-05 驾驶舱环廊式升级）：挂载时从 0 滚到首值，时长走 mountDuration
 * （设计稿 1.2s ease-out cubic）；之后的数值变化仍走 duration（320ms）。只在挂载时播一次，
 * 季度/全年切换与数据刷新不重播——那是「数据变了」，不是「页面打开了」。
 */
export default function CountUp({
  value, format, duration = 320, fromZero = false, mountDuration = 1200, className, style,
}) {
  const reduce = typeof window !== 'undefined' && window.matchMedia
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const startFromZero = fromZero && !reduce && Number.isFinite(Number(value));
  const [shown, setShown] = useState(startFromZero ? 0 : value);
  const fromRef = useRef(startFromZero ? 0 : value);
  const mountedRef = useRef(false);
  const rafRef = useRef(0);

  useEffect(() => {
    const to = Number(value);
    const from = Number(fromRef.current);
    const firstRun = !mountedRef.current;
    mountedRef.current = true;
    if (!Number.isFinite(to) || !Number.isFinite(from) || reduce || from === to) {
      setShown(value); fromRef.current = value; return undefined;
    }
    const dur = firstRun && startFromZero ? mountDuration : duration;
    const t0 = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);   // 与 --ease 同族的 ease-out
    const tick = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      setShown(from + (to - from) * ease(k));
      if (k < 1) rafRef.current = requestAnimationFrame(tick);
      else fromRef.current = to;
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
    // startFromZero 只在挂载那一刻有意义，不进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, duration, mountDuration]);

  const text = typeof format === 'function' ? format(shown) : String(shown);
  return <span className={className} style={{ fontVariantNumeric: 'tabular-nums', ...style }}>{text}</span>;
}
