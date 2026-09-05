import React, { useEffect, useRef, useState } from 'react';

/**
 * 预测收敛带 —— 产品签名之一
 * ------------------------------------------------------------------
 * 「预测」在别处都是一个静态数字，读的人无从判断它有多可信。
 * 这里把预测本身做成一个可见的动作：区间先铺满整条轨，再收敛到预测的中段区间(后端口径 p25–p75)，
 * p50 竖线随之落定 —— 收得越窄，越可信；一眼就能看出这个预测是「大致方向」
 * 还是「基本定了」。同一条轨上标着全年目标位——目标落在区间下方就是「照这个势头
 * 稳超」，落在区间里就是「悬」，落在区间上方就是「差得远」，一眼读完。
 *
 * 注意：这是一条**数值轴**（万元）。时间进度是百分比，不能画在这条轨上——
 * 57% 的时间落在金额轴的 57% 位置没有任何含义。时间进度在卡片上方的双进度条里已经有了。
 *
 * 换成任何一个邻近产品，这条带都不成立 —— 它依赖本产品特有的
 * 分位预测(p25/p50/p75) + 全年目标 三件套。
 *
 * 动效：480ms 单次收敛，只在数据变化时触发，reduced-motion 下直接落位。
 */
export default function SettleBand({
  lo, p50, hi, target, min, max,
  labelP50, labelTarget, height = 44, style,
}) {
  const [settled, setSettled] = useState(false);
  const timer = useRef(null);
  const reduce = typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

  // 数据变了就重放一次收敛；同一份数据不重复播（否则每次重渲染都在动）
  const sig = `${lo}|${p50}|${hi}|${target}`;
  useEffect(() => {
    if (reduce) { setSettled(true); return undefined; }
    setSettled(false);
    timer.current = setTimeout(() => setSettled(true), 60);
    return () => clearTimeout(timer.current);
  }, [sig, reduce]);

  const nums = [lo, p50, hi, target].map(Number).filter((n) => Number.isFinite(n));
  if (nums.length < 2) return null;

  // 轨的取值域：给两端留 8% 余量，避免目标或上界贴边看不见
  const lo0 = min != null ? Number(min) : Math.min(...nums);
  const hi0 = max != null ? Number(max) : Math.max(...nums);
  const pad = (hi0 - lo0) * 0.08 || 1;
  const a = lo0 - pad;
  const b = hi0 + pad;
  const pos = (v) => (v == null || !Number.isFinite(Number(v)) ? null
    : Math.max(0, Math.min(100, ((Number(v) - a) / (b - a)) * 100)));

  const pLo = pos(lo);
  const pHi = pos(hi);
  const pMid = pos(p50);
  const pTg = pos(target);
  const bandLeft = settled ? `${pLo}%` : '2%';
  const bandRight = settled ? `${100 - pHi}%` : '2%';

  return (
    <div className="settle" style={{ height, ...style }} role="img"
      aria-label={`预测区间 ${lo} 至 ${hi}，最可能收在 ${p50}，目标 ${target}；推算、非对账数字`}>
      <div className="settle-axis" />
      <div className="settle-band" style={{ left: bandLeft, right: bandRight }} />
      {pTg != null && <div className="settle-target" style={{ left: `${pTg}%` }} />}
      {pMid != null && <div className="settle-p50" style={{ left: `${pMid}%` }} />}
      {labelP50 && pMid != null && (
        <span className="settle-lab settle-lab-btm" data-edge={pMid < 25 ? 'start' : pMid > 75 ? 'end' : 'middle'} style={{ left: `${pMid}%` }}>{labelP50}</span>
      )}
      {labelTarget && pTg != null && (
        <span className="settle-lab settle-lab-top" data-edge={pTg < 25 ? 'start' : pTg > 75 ? 'end' : 'middle'} style={{ left: `${pTg}%` }}>{labelTarget}</span>
      )}
    </div>
  );
}
