import React, { useEffect, useRef, useState } from 'react';

/**
 * 数值到位（count-up）
 * ------------------------------------------------------------------
 * 动效预算里的第 ② 种：首屏主数字首次出现 / 数值变化时，320ms 从上一个值滑到新值。
 * 用 tabular-nums 保证宽度不抖；reduced-motion 或非有限值时直接显示终值。
 * 只给主数字用——列表里几十个数字一起跳就是噪音。
 */
export default function CountUp({ value, format, duration = 320, className, style }) {
  const [shown, setShown] = useState(value);
  const fromRef = useRef(value);
  const rafRef = useRef(0);

  useEffect(() => {
    const to = Number(value);
    const from = Number(fromRef.current);
    const reduce = typeof window !== 'undefined' && window.matchMedia
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!Number.isFinite(to) || !Number.isFinite(from) || reduce || from === to) {
      setShown(value); fromRef.current = value; return undefined;
    }
    const t0 = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);   // 与 --ease 同族的 ease-out
    const tick = (now) => {
      const k = Math.min(1, (now - t0) / duration);
      setShown(from + (to - from) * ease(k));
      if (k < 1) rafRef.current = requestAnimationFrame(tick);
      else fromRef.current = to;
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [value, duration]);

  const text = typeof format === 'function' ? format(shown) : String(shown);
  return <span className={className} style={{ fontVariantNumeric: 'tabular-nums', ...style }}>{text}</span>;
}
