import React, { useMemo, useRef, useState, useLayoutEffect } from 'react';

/**
 * 顶部滚动数据条
 * ------------------------------------------------------------------
 * 设计稿 4.1-1：横向匀速滚动的关键值，值按语义着色（红=达成/增长，绿=落后/风险）。
 * 数据全部来自已有的 /api/dashboard，不新增接口。
 * 无数据时整条不渲染，不占位、不显示占位符。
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
  // 内容装得下容器时不该滚：滚动靠「复制一份首尾相接」实现，
  // 而一份内容比容器窄时那个副本会常驻可见 —— 部门账号只剩 3 条指标，
  // 屏幕上就出现「部门 GMV … | GMV 完成率 … | 部门 GMV … 」同一个数字两遍。
  const [scrolling, setScrolling] = useState(true);

  useLayoutEffect(() => {
    const measure = () => {
      const wrap = wrapRef.current;
      const track = trackRef.current;
      if (!wrap || !track) return;
      // 渲染的是几份内容就除以几：滚动态两份、静止态一份。
      // 之前固定 /2，静止态下宽度被低估一半——缩窗/条目变多时不恢复滚动，
      // 右侧数值被 overflow 静默裁掉（2026-08-29 审计回归项）。
      const copies = scrolling ? 2 : 1;
      const oneWidth = track.scrollWidth / copies;
      setScrolling(oneWidth > wrap.clientWidth);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && wrapRef.current) ro.observe(wrapRef.current);
    return () => ro?.disconnect();
  }, [items, scrolling]);

  // 滚动要无缝，内容必须复制一份首尾相接；不滚时只渲染一份，副本不会露出来
  const rendered = useMemo(() => (scrolling ? [...items, ...items] : items), [items, scrolling]);
  // 按内容长度反推时长，保证任何条数下线速度都是 60px/s
  const duration = useMemo(() => {
    const approxWidth = items.reduce(
      (w, it) => w + String(it.label).length * 12.5 + String(it.value).length * 9 + 46, 0);
    return Math.max(20, Math.round(approxWidth / SPEED));
  }, [items]);

  if (!items.length) return null;

  return (
    <div className="ticker" ref={wrapRef} aria-label="关键经营数据滚动条">
      <div
        className="ticker-track"
        ref={trackRef}
        style={scrolling ? { animationDuration: `${duration}s` } : { animation: 'none' }}
      >
        {rendered.map((it, i) => <Item key={i} {...it} />)}
      </div>
    </div>
  );
}
