import React from 'react';

/**
 * 完成率环形仪表（驾驶舱环廊式升级，2026-09-05）
 * ------------------------------------------------------------------
 * 设计稿：118px，描边 9，从 0 生长 1.4s（ck-gauge），中心大字是完成率，
 * 下方小字是时间进度；环上一根短刻度指在时间进度的角度上，
 * 「环走没走过刻度」一眼就是"快了还是慢了"。
 *
 *  · 环长用 pathLength=100：dashoffset 直接等于 100 − 完成率，不用算周长；
 *    CSS 关键帧只写 from{100}，终值就是这里写进属性的值。
 *  · 完成率 > 100%（如运营组 GMV 313%）：环封顶画满，中心数字照实显示。
 *  · rate 为空：不画前景环，中心显示 —。
 */
export default function RingGauge({ rate, timeProgress, tone = 'up', size = 118, ariaLabel }) {
  const r = Number(rate);
  const hasRate = Number.isFinite(r);
  const pct = hasRate ? Math.max(0, Math.min(100, r)) : 0;
  const tp = Number(timeProgress);
  const hasTp = Number.isFinite(tp);
  const tpc = hasTp ? Math.max(0, Math.min(100, tp)) : null;
  // 刻度角：12 点方向为 0，顺时针
  const ang = tpc == null ? null : ((tpc * 3.6 - 90) * Math.PI) / 180;
  const cos = ang == null ? 0 : Math.cos(ang);
  const sin = ang == null ? 0 : Math.sin(ang);
  const label = ariaLabel || `完成率 ${hasRate ? `${Math.round(r)}%` : '暂无'}${hasTp ? `，时间进度 ${Math.round(tp)}%` : ''}`;

  return (
    <svg width={size} height={size} viewBox="0 0 120 120" role="img" aria-label={label} style={{ display: 'block' }}>
      <circle className="ck-ring-bg" cx="60" cy="60" r="46" fill="none" strokeWidth="9" />
      {hasRate && pct > 0 && (
        <circle
          className="ck-ring-fg" cx="60" cy="60" r="46" fill="none" strokeWidth="9"
          stroke={`var(--${tone})`} pathLength="100" strokeDasharray="100" strokeDashoffset={100 - pct}
          transform="rotate(-90 60 60)"
        />
      )}
      {ang != null && (
        <line
          x1={(60 + 40 * cos).toFixed(1)} y1={(60 + 40 * sin).toFixed(1)}
          x2={(60 + 53 * cos).toFixed(1)} y2={(60 + 53 * sin).toFixed(1)}
          stroke="var(--ink)" strokeWidth="2" opacity=".6"
        />
      )}
      <text className="ck-ring-num" x="60" y="57" textAnchor="middle">{hasRate ? `${Math.round(r)}%` : '—'}</text>
      {hasTp && <text className="ck-ring-sub" x="60" y="74" textAnchor="middle">{`时间 ${Math.round(tp)}%`}</text>}
    </svg>
  );
}
