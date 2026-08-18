import React from 'react';

/**
 * 半环仪表（内联 SVG）
 * ------------------------------------------------------------------
 * 设计方案 §4.1-3：达成概率用半环表达。概率越高越好，因此高=达成红、低=落后绿。
 * 用 stroke-dasharray 画弧，不依赖任何图表库。
 */
const toneOf = (p) => (p >= 70 ? 'up' : p >= 40 ? 'downSoft' : 'down');

export default function Gauge({ value = 0, size = 132, label, sub }) {
  const pct = Math.max(0, Math.min(100, Number(value) || 0));
  const R = 46;
  const CX = 50;
  const CY = 52;
  const ARC = Math.PI * R;                 // 半环弧长
  const on = (pct / 100) * ARC;
  const tone = toneOf(pct);
  // 半环：从左端点走到右端点
  const d = `M ${CX - R} ${CY} A ${R} ${R} 0 0 1 ${CX + R} ${CY}`;

  return (
    <div style={{ width: size, maxWidth: '100%' }} role="img"
      aria-label={`${label || '达成概率'} ${pct.toFixed(0)}%`}>
      <svg viewBox="0 0 100 62" style={{ width: '100%', display: 'block' }}>
        <path d={d} fill="none" stroke="var(--sunk)" strokeWidth="9" />
        <path d={d} fill="none" stroke={`var(--${tone})`} strokeWidth="9"
          strokeDasharray={`${on.toFixed(2)} ${ARC.toFixed(2)}`} strokeLinecap="butt" />
        <text x="50" y="46" textAnchor="middle"
          style={{ fontFamily: 'var(--font-mono)', fontSize: 20, fontWeight: 600, fill: `var(--${tone})` }}>
          {pct.toFixed(0)}
        </text>
        <text x="50" y="57" textAnchor="middle" style={{ fontSize: 7.5, fill: 'var(--faint)' }}>%</text>
      </svg>
      {(label || sub) && (
        <div style={{ textAlign: 'center', marginTop: 2 }}>
          {label && <div style={{ fontSize: 12.5, color: 'var(--dim)' }}>{label}</div>}
          {sub && <div style={{ fontSize: 11.5, color: 'var(--faint)', marginTop: 1 }}>{sub}</div>}
        </div>
      )}
    </div>
  );
}
