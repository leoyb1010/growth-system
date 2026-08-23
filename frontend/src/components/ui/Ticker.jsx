import React, { useMemo } from 'react';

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
  // 滚动要无缝，内容必须复制一份首尾相接
  const doubled = useMemo(() => [...items, ...items], [items]);
  // 按内容长度反推时长，保证任何条数下线速度都是 60px/s
  const duration = useMemo(() => {
    const approxWidth = items.reduce(
      (w, it) => w + String(it.label).length * 12.5 + String(it.value).length * 9 + 46, 0);
    return Math.max(20, Math.round(approxWidth / SPEED));
  }, [items]);

  if (!items.length) return null;

  return (
    <div className="ticker" aria-label="关键经营数据滚动条">
      <div className="ticker-track" style={{ animationDuration: `${duration}s` }}>
        {doubled.map((it, i) => <Item key={i} {...it} />)}
      </div>
    </div>
  );
}
