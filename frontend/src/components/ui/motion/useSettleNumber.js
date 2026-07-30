import { useState, useEffect, useRef } from 'react';

/**
 * useSettleNumber — 带轻微过冲的数字落定动画（leotexiao 087 Confidence Settle）
 * 相比 useCountUp 的单调 easeOut：先冲过目标 ~4% 再弹回落定，"测量后落定"的手感。
 * 支持 IntersectionObserver 进视口才触发（leotexiao 056 Odometer Count-up）。
 *
 * @param {number} end 目标值
 * @param {object} opts { duration=1100, overshoot=0.04, inView=false, ref }
 * @returns {number} 当前显示值（四舍五入）
 */
export default function useSettleNumber(end, { duration = 1100, overshoot = 0.04, inView = false, ref } = {}) {
  const [value, setValue] = useState(0);
  const rafRef = useRef(null);
  const [armed, setArmed] = useState(!inView);

  useEffect(() => {
    if (!inView || !ref?.current || armed) return undefined;
    if (typeof IntersectionObserver === 'undefined') { setArmed(true); return undefined; }
    const ob = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setArmed(true); ob.disconnect(); }
    }, { threshold: 0.3 });
    ob.observe(ref.current);
    return () => ob.disconnect();
  }, [inView, ref, armed]);

  useEffect(() => {
    if (!armed) return undefined;
    const target = Number(end) || 0;
    if (target === 0) { setValue(0); return undefined; }
    const reduced = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) { setValue(target); return undefined; }

    const start = value;
    const peak = target + (target - start) * overshoot; // 过冲点
    let t0 = null;
    const animate = (ts) => {
      if (!t0) t0 = ts;
      const p = Math.min((ts - t0) / duration, 1);
      let cur;
      if (p < 0.62) {
        // 阶段1：easeOut 冲到过冲点
        const q = p / 0.62;
        cur = start + (peak - start) * (1 - Math.pow(1 - q, 3));
      } else {
        // 阶段2：easeInOut 从过冲点回落到目标
        const q = (p - 0.62) / 0.38;
        cur = peak + (target - peak) * (q * q * (3 - 2 * q));
      }
      setValue(Math.round(cur));
      if (p < 1) rafRef.current = requestAnimationFrame(animate);
    };
    rafRef.current = requestAnimationFrame(animate);
    return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [end, armed, duration, overshoot]);

  return value;
}
