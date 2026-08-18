import React from 'react';

/**
 * 子弹图（内联 SVG）
 * ------------------------------------------------------------------
 * 设计方案 §4.3 底部：一条轨里同时表达「实际 / 预测 / 目标」三个量。
 *  - 实际：深实心条（--ink）
 *  - 预测：浅底 + 边框条（--upWash / --upSoft），画在实际之下作背景
 *  - 目标：2px 竖线刻度，落在按比例算出的位置
 * 三者共用同一个位置函数 posOf，避免刻度与条错位（方案 §5-4）。
 */
export default function Bullet({
  actual = 0, forecast = null, target = null, max = null, height = 22, label,
}) {
  const top = Number(max) || Math.max(actual || 0, forecast || 0, target || 0) * 1.08 || 1;
  const posOf = (v) => Math.max(0, Math.min(100, (Number(v) / top) * 100));

  const aw = posOf(actual);
  const fw = forecast != null ? posOf(forecast) : null;
  const tx = target != null ? posOf(target) : null;
  // 预测达标与否决定这条轨的语气：预测能到目标是好消息
  const tone = target != null && forecast != null
    ? (forecast >= target ? 'up' : 'down')
    : 'up';

  return (
    <div style={{ width: '100%' }} role="img"
      aria-label={`${label || ''} 实际 ${actual}${target != null ? `，目标 ${target}` : ''}${forecast != null ? `，预测 ${forecast}` : ''}`}>
      <svg viewBox="0 0 100 10" preserveAspectRatio="none"
        style={{ width: '100%', height, display: 'block' }}>
        {/* 轨底 */}
        <rect x="0" y="0" width="100" height="10" fill="var(--sunk)" />
        {/* 预测条：浅底 + 边框，压在实际之下 */}
        {fw != null && (
          <rect x="0" y="0" width={fw} height="10"
            fill={`var(--${tone}Wash)`} stroke={`var(--${tone}Soft)`} strokeWidth="1"
            vectorEffect="non-scaling-stroke" />
        )}
        {/* 实际条：深实心，高度收窄以便与预测条区分 */}
        <rect x="0" y="2.5" width={aw} height="5" fill="var(--up)" />
        {/* 目标刻度：与条共用 posOf，位置必然对齐 */}
        {tx != null && (
          <line x1={tx} y1="-1" x2={tx} y2="11" stroke="var(--graphite)" strokeWidth="2"
            vectorEffect="non-scaling-stroke" />
        )}
      </svg>
    </div>
  );
}
