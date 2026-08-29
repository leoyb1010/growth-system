import React, { useEffect, useMemo, useRef, useState, useLayoutEffect } from 'react';

/**
 * 顶部滚动数据条
 * ------------------------------------------------------------------
 * 设计稿 4.1-1：横向匀速滚动的关键值，值按语义着色（红=达成/增长，绿=落后/风险）。
 * 数据全部来自已有的 /api/dashboard，不新增接口。
 * 无数据时整条不渲染，不占位、不显示占位符。
 *
 * 2026-08-29 产品决策（Leo 拍板）：数据条**恒定滚动**——内容不足容器宽时
 * 把单份内容平铺重复补足一个 ≥容器宽 的循环单元，再复制一份做无缝循环。
 * 这取代了 v1.83.0「装得下就静止」的方案：当时静止是为了避免复制副本常驻可见
 * （同屏两遍「部门 GMV」），恒定滚动下重复本身就是跑马灯的语义，不再是缺陷。
 * 无障碍例外：prefers-reduced-motion 下静止且只渲染一份，不平铺。
 */
const SPEED = 60; // px/s，设计稿指定的匀速
const textTone = (tone) => ({ upSoft: 'upSoftText', downSoft: 'downSoftText', mute: 'faint' }[tone] || tone);

function Item({ label, value, unit, tone }) {
  return (
    <span className="ticker-item">
      <span className="ticker-label">{label}</span>
      <span className="ticker-value" style={{ color: tone ? `var(--${textTone(tone)})` : 'var(--ink)' }}>
        {value}
      </span>
      {unit ? <span className="ticker-unit">{unit}</span> : null}
    </span>
  );
}

export default function Ticker({ items = [] }) {
  const wrapRef = useRef(null);
  const trackRef = useRef(null);
  // 单份内容的平铺次数：凑出一个不小于容器宽的循环单元，-50% 位移才能无缝
  const [repeat, setRepeat] = useState(1);
  const [duration, setDuration] = useState(40);
  const repeatRef = useRef(1);
  repeatRef.current = repeat;
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(!!mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  useLayoutEffect(() => {
    if (reducedMotion) return undefined;
    const measure = () => {
      const wrap = wrapRef.current;
      const track = trackRef.current;
      if (!wrap || !track) return;
      const tile = track.scrollWidth / 2;      // 循环单元宽（track 恒渲染两份单元）
      const unit = tile / repeatRef.current;   // 单份内容宽（与平铺次数无关，收敛只需一轮）
      if (!(unit > 0) || !(wrap.clientWidth > 0)) return;
      const next = Math.max(1, Math.ceil(wrap.clientWidth / unit));
      if (next !== repeatRef.current) setRepeat(next);
      // 线速度恒定 60px/s：时长按真实像素宽算，不再按字数估（估宽在中英文混排下漂移）
      setDuration(Math.max(20, Math.round((unit * next) / SPEED)));
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && wrapRef.current) ro.observe(wrapRef.current);
    return () => ro?.disconnect();
  }, [items, repeat, reducedMotion]);

  const rendered = useMemo(() => {
    if (reducedMotion) return items; // 静止态只展示一份，平铺的重复在不滚时是噪音
    const tile = [];
    for (let i = 0; i < repeat; i++) tile.push(...items);
    return [...tile, ...tile];
  }, [items, repeat, reducedMotion]);

  if (!items.length) return null;

  return (
    <div className="ticker" ref={wrapRef} aria-label="关键经营数据滚动条">
      <div
        className="ticker-track"
        ref={trackRef}
        style={reducedMotion ? { animation: 'none' } : { animationDuration: `${duration}s` }}
      >
        {rendered.map((it, i) => <Item key={i} {...it} />)}
      </div>
    </div>
  );
}
