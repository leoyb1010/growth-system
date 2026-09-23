import React, { useEffect, useRef, useState } from 'react';
import useReducedMotion from '../../hooks/useReducedMotion';

/**
 * 数值到位（count-up）
 * ------------------------------------------------------------------
 * 动效预算里的第 ② 种：数值变化时，320ms 从「屏幕上现在显示的数」滑到新值。
 * 用 tabular-nums 保证宽度不抖；reduced-motion 或非有限值时直接显示终值。
 * 只给主数字用——列表里几十个数字一起跳就是噪音。
 *
 * fromZero（2026-09-05 驾驶舱环廊式升级）：挂载时从 0 滚到首值，时长走 mountDuration。
 * 2026-09-23 v1.101.0：
 *   · 起点永远是「当前显示值」：旧实现只在动画播完时更新起点，中途数值再变就从旧起点倒退重播
 *     （预测页 350ms 防抖 + 480ms 动画正好撞上）；
 *   · 减弱动态效果改为实时联动（旧实现只在渲染时读一次）；
 *   · memoryKey：记住这个数上次在屏幕上是多少（本次打开网页内）。再次进入页面时，
 *     数没变就直接显示、变了就从旧值滚到新值 —— 「刚才改的那个数」会被看见，而不是每次都从 0 重演。
 */
const memory = new Map();
// 换账号不留上一位的数：会话结束时清空（否则新账号首屏会先从上一位的主数字滚过来，部门数据隔离破一瞬）
if (typeof window !== 'undefined') window.addEventListener('leobms:session-end', () => memory.clear());

const isNumeric = (v) => v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v));

export default function CountUp({
  value, format, duration = 320, fromZero = false, mountDuration = 1200, memoryKey, className, style,
}) {
  const reduce = useReducedMotion();
  const remembered = memoryKey != null && memory.has(memoryKey) ? memory.get(memoryKey) : undefined;
  const startRef = useRef(null);
  if (startRef.current === null) {
    // 首帧显示什么：记忆里的上次值 > 0（仅入场编排）> 终值
    if (!isNumeric(value) || reduce) startRef.current = { shown: value, zero: false };
    else if (remembered !== undefined) startRef.current = { shown: remembered, zero: false };
    else if (fromZero) startRef.current = { shown: 0, zero: true };
    else startRef.current = { shown: value, zero: false };
  }
  const [shown, setShown] = useState(startRef.current.shown);
  const shownRef = useRef(startRef.current.shown);
  const firstRef = useRef(true);
  const rafRef = useRef(0);

  useEffect(() => {
    const first = firstRef.current;
    firstRef.current = false;
    if (!isNumeric(value)) {
      cancelAnimationFrame(rafRef.current);
      shownRef.current = value; setShown(value);
      return undefined;
    }
    const to = Number(value);
    if (memoryKey != null) memory.set(memoryKey, to);
    const from = Number(shownRef.current);
    if (reduce || !Number.isFinite(from) || from === to) {
      cancelAnimationFrame(rafRef.current);
      shownRef.current = to; setShown(to);
      return undefined;
    }
    const dur = first && startRef.current.zero ? mountDuration : duration;
    const t0 = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);   // 与 --ease 同族的 ease-out
    const tick = (now) => {
      const k = Math.min(1, (now - t0) / dur);
      const v = from + (to - from) * ease(k);
      shownRef.current = v;
      setShown(v);
      if (k < 1) rafRef.current = requestAnimationFrame(tick);
      else { shownRef.current = to; setShown(to); }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
    // memoryKey 只决定挂载时的起点与写回位置，不参与重跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, duration, mountDuration, reduce]);

  const text = typeof format === 'function' ? format(shown) : String(shown);
  return <span className={className} style={{ fontVariantNumeric: 'tabular-nums', ...style }}>{text}</span>;
}

export const __private = { memory };
