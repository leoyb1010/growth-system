import React, { useMemo, useRef, useState } from 'react';
import { numberText, yuanToWan } from './homeData';
import { buildLineSegments, buildTrendSeries, stepTrendDate } from './trendData';

const W = 400;
const H = 96;
const PAD_L = 4;
const PAD_R = 4;
const PAD_T = 10;
const PAD_B = 10;
const PLOT_W = W - PAD_L - PAD_R;
const PLOT_H = H - PAD_T - PAD_B;

export default function HomeCpsTrend({
  period,
  rows = [],
  cutoff,
  selectedDate = null,
  onSelectDate,
}) {
  const points = useMemo(
    () => buildTrendSeries(period, rows, cutoff),
    [period, rows, cutoff],
  );
  const [hoverDate, setHoverDate] = useState(null);
  const svgRef = useRef(null);

  const latestRecorded = useMemo(() => {
    for (let i = points.length - 1; i >= 0; i -= 1) {
      if (points[i].signingGmv !== null) return points[i];
    }
    return points[points.length - 1] || null;
  }, [points]);

  const activeDate = hoverDate || selectedDate || latestRecorded?.date || null;
  const activeIndex = points.findIndex((p) => p.date === activeDate);
  const activePoint = activeIndex >= 0 ? points[activeIndex] : null;

  // Y 轴基线固定为 0，上限取签约 GMV 与 7 日均线的最大正值
  const maxVal = useMemo(() => {
    let m = 0;
    for (const p of points) {
      if (p.signingGmv !== null && p.signingGmv > m) m = p.signingGmv;
      if (p.ma7 !== null && p.ma7 > m) m = p.ma7;
    }
    return m > 0 ? m : 1;
  }, [points]);

  const xOf = (idx) => {
    if (points.length <= 1) return PAD_L + PLOT_W / 2;
    return PAD_L + (idx / (points.length - 1)) * PLOT_W;
  };
  const yOf = (val) => PAD_T + PLOT_H - (Math.max(0, val) / maxVal) * PLOT_H;

  const primary = useMemo(() => buildLineSegments(points, (p) => p.signingGmv), [points]);
  const ma7 = useMemo(() => buildLineSegments(points, (p) => p.ma7), [points]);
  const zeroPoints = useMemo(
    () => points.map((p, index) => (p.state === 'zero' ? { index, point: p } : null)).filter(Boolean),
    [points],
  );

  const pathFor = (seg) =>
    seg.map((pt, i) => `${i === 0 ? 'M' : 'L'}${xOf(pt.index).toFixed(1)},${yOf(pt.value).toFixed(1)}`).join(' ');

  const dateFromPointer = (clientX) => {
    const el = svgRef.current;
    if (!el || !points.length) return null;
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0)) return null;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const idx = Math.round(ratio * Math.max(0, points.length - 1));
    return points[idx]?.date || null;
  };

  const handlePointerMove = (e) => {
    const d = dateFromPointer(e.clientX);
    if (d) setHoverDate(d);
  };

  const handlePointerDown = (e) => {
    const d = dateFromPointer(e.clientX);
    if (!d) return;
    setHoverDate(d);
    onSelectDate?.(d === selectedDate ? null : d);
  };

  const handlePointerExit = () => setHoverDate(null);

  const handleKeyDown = (e) => {
    if (!points.length) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = stepTrendDate(points, activeDate, e.key === 'ArrowRight' ? 1 : -1);
      if (next) setHoverDate(next);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (activeDate) onSelectDate?.(activeDate === selectedDate ? null : activeDate);
    } else if (e.key === 'Escape') {
      setHoverDate(null);
      if (selectedDate) onSelectDate?.(null);
    }
  };

  const isLocked = Boolean(selectedDate && activeDate === selectedDate);
  const readoutText = !activePoint
    ? '暂无趋势数据'
    : activePoint.state === 'missing'
      ? `${activePoint.date} · 未录入（不按0计）${activePoint.ma7 !== null ? ` · 7日均线（按已录入日）${numberText(yuanToWan(activePoint.ma7))} 万元` : ''}`
      : `${activePoint.date}${isLocked ? ' · 已选中' : ''} · 签约GMV ${numberText(yuanToWan(activePoint.signingGmv))} 万元 · 实收 ${numberText(yuanToWan(activePoint.actualAmount))} 万元 · 7日均线（按已录入日）${activePoint.ma7 === null ? '—' : `${numberText(yuanToWan(activePoint.ma7))} 万元`}`;

  return (
    <div className="mh-trend-wrap" data-testid="home-cps-trend">
      <div className="mh-trend-readout" aria-live="polite" data-testid="home-cps-trend-readout">
        <span>{readoutText}</span>
        {selectedDate && onSelectDate && (
          <button
            type="button"
            className="mh-day-jump"
            onClick={() => onSelectDate(null)}
          >
            取消选中
          </button>
        )}
      </div>
      <div
        className="mh-trend"
        role="img"
        tabIndex={0}
        aria-label={`当前筛选每日签约GMV趋势，缺失日断线，支持左右方向键逐日查看与点击联动热力图。${readoutText}`}
        onPointerMove={handlePointerMove}
        onPointerDown={handlePointerDown}
        onPointerLeave={handlePointerExit}
        onPointerCancel={handlePointerExit}
        onKeyDown={handleKeyDown}
      >
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
          {/* Y=0 基线与顶部峰值参考线 */}
          <line x1={PAD_L} x2={W - PAD_R} y1={yOf(0)} y2={yOf(0)} stroke="var(--line)" strokeWidth="1" />
          <line
            x1={PAD_L}
            x2={W - PAD_R}
            y1={PAD_T}
            y2={PAD_T}
            stroke="var(--line)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />

          {/* 7 日移动均线（按已录入日，≥3 天有效录入才绘制） */}
          {ma7.segments.map((seg, i) => (
            <path
              key={`ma-${i}`}
              d={pathFor(seg)}
              fill="none"
              stroke="var(--graphite)"
              strokeWidth="1.2"
              strokeDasharray="3 3"
              opacity="0.7"
              vectorEffect="non-scaling-stroke"
            />
          ))}

          {/* 每日签约 GMV 主折线（缺失日断线） */}
          {primary.segments.map((seg, i) => (
            <path
              key={`seg-${i}`}
              d={pathFor(seg)}
              fill="none"
              stroke="var(--up)"
              strokeWidth="1.7"
              vectorEffect="non-scaling-stroke"
            />
          ))}

          {/* 单点孤立日画点不画线 */}
          {primary.isolated.map((pt) => (
            <circle
              key={`iso-${pt.point.date}`}
              cx={xOf(pt.index)}
              cy={yOf(pt.value)}
              r="2.6"
              fill="var(--up)"
            />
          ))}

          {/* 实录为 0 的日期用空心点标示，与未录入区隔 */}
          {zeroPoints.map((z) => (
            <circle
              key={`zero-${z.point.date}`}
              cx={xOf(z.index)}
              cy={yOf(0)}
              r="2.4"
              fill="var(--panel)"
              stroke="var(--graphite)"
              strokeWidth="1.2"
            />
          ))}

          {/* 活动十字准星与焦点圆点 */}
          {activePoint && activeIndex >= 0 && (
            <>
              <line
                x1={xOf(activeIndex)}
                x2={xOf(activeIndex)}
                y1={PAD_T}
                y2={yOf(0)}
                stroke="var(--accent)"
                strokeWidth="1"
                strokeDasharray="2 2"
                opacity="0.55"
              />
              {activePoint.signingGmv !== null && (
                <circle
                  cx={xOf(activeIndex)}
                  cy={yOf(activePoint.signingGmv)}
                  r="3.4"
                  fill="var(--panel)"
                  stroke="var(--up)"
                  strokeWidth="2"
                />
              )}
            </>
          )}
        </svg>
      </div>
      <div className="mh-trend-legend">
        <span><i className="mh-tl-gmv" />每日签约GMV（缺失断线）</span>
        <span><i className="mh-tl-ma7" />7日均线（按已录入日）</span>
        <span>点击日期联动热力图</span>
      </div>
    </div>
  );
}
