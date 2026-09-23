import { useLayoutEffect, useRef } from 'react';
import useReducedMotion from './useReducedMotion';

/**
 * 位置连续（动效 ⑥ FLIP · 2026-09-23 v1.101.0）
 * ------------------------------------------------------------------
 * 换视角、筛选、排序时，列表整块重挂再淡入 —— 每一行都「跳」到新位置，读的人找不回刚才看的那一行。
 * 这里在每次提交后量一遍每行（data-flip-key）相对容器的位置，与上一次比：
 *   · 还在的行：从旧位置滑到新位置（200ms，只动 transform）；
 *   · 新出现的行：原地由浅到实、上浮 6px 落定；
 *   · 消失的行：直接离场（其余行补位的滑动已经交代了去向）。
 * 超过 limit 行或开了减弱动态效果就不做（长列表逐行动画是噪音，也吃性能）。
 * 用 Web Animations（element.animate）而不是 CSS 类：每行位移量不同，且不会与行本身的 hover 过渡打架。
 */
const EASE = 'cubic-bezier(.22, .61, .36, 1)';
const DURATION = 200;   // --t-base

export default function useFlip(containerRef, signature, { limit = 40, disabled = false } = {}) {
  const reduce = useReducedMotion();
  const prevRef = useRef(null);
  const sigRef = useRef(signature);

  // 每次提交都量（≤limit 行时），只在「顺序签名」变了才播：这样上一张快照永远是最新的，
  // 列表里别的变化（行高因文字更新而变）不会在下一次筛选时被误当成位移。
  useLayoutEffect(() => {
    const root = containerRef.current;
    const changed = sigRef.current !== signature;
    sigRef.current = signature;
    if (!root) { prevRef.current = null; return; }
    const nodes = [...root.querySelectorAll('[data-flip-key]')];
    if (nodes.length > limit) { prevRef.current = null; return; }
    const base = root.getBoundingClientRect();
    const next = new Map();
    for (const n of nodes) {
      const r = n.getBoundingClientRect();
      next.set(n.dataset.flipKey, { x: r.left - base.left, y: r.top - base.top });
    }
    const prev = prevRef.current;
    prevRef.current = next;
    if (!changed || !prev || reduce || disabled || typeof nodes[0]?.animate !== 'function') return;
    for (const n of nodes) {
      const was = prev.get(n.dataset.flipKey);
      const now = next.get(n.dataset.flipKey);
      if (was) {
        const dx = was.x - now.x;
        const dy = was.y - now.y;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        n.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: DURATION, easing: EASE });
      } else {
        n.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: DURATION, easing: EASE });
      }
    }
  });
}
