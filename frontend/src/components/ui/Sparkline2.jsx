import React, { useEffect, useId, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { isRefinedRoute } from './refinedScope';

/**
 * 走势线（内联 SVG，按真实像素绘制）
 * ------------------------------------------------------------------
 * 2026-08-19 重写。旧版用 viewBox 100×34 + preserveAspectRatio="none"，
 * 放进 700px 宽的主角卡里被横向拉了 7 倍：末端圆点成椭圆、曲线被扯平、面积糊成一片。
 * 这次：ResizeObserver 量容器真实宽度，坐标按像素算，线宽恒定 1.5px，
 * 末点是真圆点 + 可选数值标注，曲线用单调三次样条（不过冲、不画出并不存在的波动），
 * 面积只留 10% 透明度，上下各留 12% 呼吸，不再贴边。
 *
 * props
 *  - data        数值数组（从旧到新）
 *  - tone        语义令牌名，默认 up
 *  - height      绘制高度(px)
 *  - hollowLast  末点空心（「至今」这类未走完的周期）
 *  - area        是否画面积
 *  - showValue   末点旁标数值
 *  - format      数值格式化函数
 *  - draw        描线入场（驾驶舱环廊式升级，2026-09-05）：线段 pathLength=1，
 *                dashoffset 1→0 走 .ck-draw-line（1.6s，延迟 .4s），末点与数值随后淡入。
 *                只在挂载时播一次；reduced-motion 由全局规则直达终值。
 *  - showDot     是否画末点（指标带的 20px 迷你线不画）
 *  - strokeWidth 线宽，默认 1.5
 */
function monotonePath(xs, ys) {
  // Fritsch–Carlson 单调三次插值：不会在两点之间画出多余的峰谷
  const n = xs.length;
  if (n < 2) return '';
  const d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i] || 1));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = Math.hypot(a, b);
    if (h > 3) { m[i] = 3 * a / h * d[i]; m[i + 1] = 3 * b / h * d[i]; }
  }
  let p = `M${xs[0].toFixed(1)},${ys[0].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const dx = (xs[i + 1] - xs[i]) / 3;
    p += ` C${(xs[i] + dx).toFixed(1)},${(ys[i] + m[i] * dx).toFixed(1)} ${(xs[i + 1] - dx).toFixed(1)},${(ys[i + 1] - m[i + 1] * dx).toFixed(1)} ${xs[i + 1].toFixed(1)},${ys[i + 1].toFixed(1)}`;
  }
  return p;
}

export default function Sparkline2({
  data = [], tone = 'up', height = 44, hollowLast = false, area = true, showValue = false, format,
  draw = false, showDot = true, strokeWidth = 1.5,
}) {
  const refined = isRefinedRoute(useLocation().pathname);
  const uid = useId().replace(/:/g, '');
  const wrapRef = useRef(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = wrapRef.current; if (!el) return undefined;
    const measure = () => setW(el.clientWidth || 0);
    measure();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') { ro = new ResizeObserver(measure); ro.observe(el); }
    else window.addEventListener('resize', measure);
    return () => { if (ro) ro.disconnect(); else window.removeEventListener('resize', measure); };
  }, []);

  // 缺失点（null / ''）直接跳过：Number(null) 是 0，会画出一个并不存在的低谷
  const pts = (data || []).filter((v) => v != null && v !== '').map(Number).filter((v) => Number.isFinite(v));
  const stroke = `var(--${tone})`;
  const H = height;
  const R = showDot ? 3.5 : 0;
  const PAD_X = showValue ? 6 : (showDot ? 4 : 1), PAD_Y = Math.max(showDot ? 5 : 2, H * 0.12);
  const valueW = showValue ? 56 : 0;

  if (pts.length < 2 || w < 24) {
    return (
      <div ref={wrapRef} style={{ width: '100%', height: H }}>
        {pts.length < 2 && w > 0 && (
          <svg width={w} height={H} role="img" aria-label="数据不足，无走势" style={{ display: 'block' }}>
            <line x1="0" y1={H - 1} x2={w} y2={H - 1} stroke="var(--line)" strokeWidth="1" />
          </svg>
        )}
      </div>
    );
  }

  const min = Math.min(...pts), max = Math.max(...pts);
  const span = max - min || 1;
  const innerW = w - PAD_X * 2 - valueW - R;
  const xs = pts.map((_, i) => PAD_X + (i / (pts.length - 1)) * innerW);
  const ys = pts.map((v) => PAD_Y + (1 - (v - min) / span) * (H - PAD_Y * 2));
  const line = monotonePath(xs, ys);
  const areaPath = `${line} L${xs[xs.length - 1].toFixed(1)},${H} L${xs[0].toFixed(1)},${H} Z`;
  const lx = xs[xs.length - 1], ly = ys[ys.length - 1];
  const lastText = typeof format === 'function' ? format(pts[pts.length - 1]) : String(pts[pts.length - 1]);
  const lateClass = draw ? 'ck-draw-late' : undefined;

  return (
    <div ref={wrapRef} style={{ width: '100%', height: H }}>
      <svg width={w} height={H} role="img" aria-label={`走势 ${pts.length} 点，最新 ${lastText}`} style={{ display: 'block', overflow: 'visible' }}>
        {area && (refined ? <path className={lateClass} d={areaPath} fill={stroke} fillOpacity="0.08" /> : (
          <>
            <defs>
              <linearGradient id={`sp-${uid}`} x1="0" y1="0" x2="0" y2="1">{/* skeleton-free area tint: mask-image 等价的淡出，非装饰 */}
                <stop offset="0" stopColor={stroke} stopOpacity=".14" />
                <stop offset="1" stopColor={stroke} stopOpacity="0" />
              </linearGradient>
            </defs>
            <path className={lateClass} d={areaPath} fill={`url(#sp-${uid})`} />
          </>
        ))}
        <path
          className={draw ? 'ck-draw-line' : undefined}
          d={line} fill="none" stroke={stroke} strokeWidth={strokeWidth} strokeLinejoin="round" strokeLinecap="round"
          pathLength={draw ? 1 : undefined} strokeDasharray={draw ? 1 : undefined}
        />
        {showDot && <circle className={lateClass} cx={lx} cy={ly} r={R} fill={hollowLast ? 'var(--panel)' : stroke} stroke={stroke} strokeWidth="1.5" />}
        {showValue && (
          <text className={['sparkline-value', lateClass].filter(Boolean).join(' ')} x={lx + R + 5} y={ly + 4} fontFamily="var(--font-mono)" fontSize="11.5" fill="var(--dim)">{lastText}</text>
        )}
      </svg>
    </div>
  );
}
