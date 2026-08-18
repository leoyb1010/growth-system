import React, { useId } from 'react';

/**
 * 走势线（内联 SVG）
 * ------------------------------------------------------------------
 * 设计方案 §4.1-2：指标带里每格一条整宽走势线，独立占一行，不与大数字抢空间。
 * 不引入图表库——一条折线不值得为它加运行时。
 *
 * props
 *  - data      数值数组（从旧到新）
 *  - tone      语义令牌名，默认 up
 *  - height    绘制高度
 *  - showLast  末点是否画实心点
 *  - hollowLast 末点画空心（用于「至今」这类未走完的周期，避免看成已定稿）
 */
export default function Sparkline2({
  data = [], tone = 'up', height = 34, showLast = true, hollowLast = false, area = true,
}) {
  const uid = useId().replace(/:/g, '');
  const pts = (data || []).map(Number).filter((v) => Number.isFinite(v));
  if (pts.length < 2) {
    // 数据不足两点画不出趋势：留一条基线，不留空洞也不假装有走势
    return (
      <svg viewBox="0 0 100 20" preserveAspectRatio="none"
        style={{ width: '100%', height, display: 'block' }} role="img" aria-label="数据不足，无走势">
        <line x1="0" y1="19" x2="100" y2="19" stroke="var(--line)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
    );
  }

  const W = 100;
  const H = 20;
  const PAD = 1.6;                       // 给线宽留边，避免顶格被裁
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const x = (i) => (i / (pts.length - 1)) * W;
  const y = (v) => PAD + (1 - (v - min) / span) * (H - PAD * 2);

  const line = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' ');
  const fill = `${line} L${W},${H} L0,${H} Z`;
  const lastX = x(pts.length - 1);
  const lastY = y(pts[pts.length - 1]);
  const stroke = `var(--${tone})`;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none"
      style={{ width: '100%', height, display: 'block', overflow: 'visible' }}
      role="img" aria-label={`走势，共 ${pts.length} 点`}>
      {area && (
        <>
          <defs>
            <linearGradient id={`sg${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.16" />
              <stop offset="100%" stopColor={stroke} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={fill} fill={`url(#sg${uid})`} stroke="none" />
        </>
      )}
      <path d={line} fill="none" stroke={stroke} strokeWidth="1.5"
        strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {showLast && (
        <circle cx={lastX} cy={lastY} r="2"
          fill={hollowLast ? 'var(--panel)' : stroke}
          stroke={stroke} strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}
