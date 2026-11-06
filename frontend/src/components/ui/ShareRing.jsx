import React, { useEffect, useRef, useState } from 'react';

/**
 * 三七留成环 —— 产品签名之一
 * ------------------------------------------------------------------
 * 连包投流的经济结构是这个业务最反直觉的地方：我方每期只留成 30%、但不垫投放，
 * 首单即盈利；渠道拿 70%，却要自垫投放费、靠后续续费才回本。
 * 一句话讲不明白，一张表更看不出来 —— 所以把它画成一个环：
 *   · 灰的一大段  = 渠道那 70%
 *   · 红的一段    = 我方留成 30%
 *   · 红里被啃掉的一小块（风险绿）= 冲量成本
 *     —— 客诉率超标时买入的无客诉单，钱是从我方那 30% 里直接扣的，不动 GMV。
 * 环心是净留成金额与**有效留成率**：名义 30%、被冲量啃完之后还剩几个点，一眼可见。
 *
 * 几何：与 Ledger Icons 同源的硬朗性格，但段与段之间必须严丝合缝，
 * 因此弧用 butt 端点（square 会让相邻段互相压掉半个线宽，读出来的比例就不准了）。
 * 动效：480ms「数据到位」单次绘入，reduced-motion 直接落位。
 */
const R = 54;          // 半径
const SW = 11;         // 环宽（内径留给中心数字与标签，不贴环）
const C = 2 * Math.PI * R;

function Arc({ from, to, color, delay = 0, run }) {
  // from/to 为 0–1 的占比位置，12 点方向起、顺时针
  const len = Math.max(0, to - from) * C;
  if (len <= 0.2) return null;
  return (
    <circle
      cx="64" cy="64" r={R} fill="none" stroke={color} strokeWidth={SW} strokeLinecap="butt"
      strokeDasharray={`${len} ${C - len}`}
      strokeDashoffset={run ? -from * C : -from * C + len}
      style={{
        transform: 'rotate(-90deg)', transformOrigin: '64px 64px',
        transition: `stroke-dashoffset var(--t-settle) var(--ease) ${delay}ms`,
      }}
    />
  );
}

export default function ShareRing({
  ourPct, erosionPct = 0, centerValue, centerLabel, footNote, size = 128,
}) {
  const reduce = typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const [run, setRun] = useState(!!reduce);
  const t = useRef(null);
  useEffect(() => {
    if (reduce) { setRun(true); return undefined; }
    setRun(false);
    t.current = setTimeout(() => setRun(true), 40);
    return () => clearTimeout(t.current);
  }, [ourPct, erosionPct, reduce]);

  const ours = Math.max(0, Math.min(1, Number(ourPct) / 100 || 0));
  // 侵蚀是「我方留成里的百分之多少」，所以要折算回整环的占比
  const eroded = Math.max(0, Math.min(1, Number(erosionPct) / 100 || 0)) * ours;
  const kept = ours - eroded;

  return (
    <div className="ring-wrap" style={{ width: size }}>
      <svg viewBox="0 0 128 128" width={size} height={size} role="img"
        aria-label={`我方留成 ${(ours * 100).toFixed(0)}%，其中冲量成本侵蚀 ${erosionPct}%`}>
        <circle cx="64" cy="64" r={R} fill="none" stroke="var(--line)" strokeWidth={SW} />
        <Arc from={0} to={kept} color="var(--up)" run={run} />
        <Arc from={kept} to={ours} color="var(--down)" delay={120} run={run} />
      </svg>
      <div className="ring-mid">
        <div className="ring-v">{centerValue}</div>
        <div className="ring-l">{centerLabel}</div>
      </div>
      {footNote && <div className="ring-foot">{footNote}</div>}
    </div>
  );
}
