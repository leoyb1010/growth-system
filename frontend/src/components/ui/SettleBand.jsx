import React, { useEffect, useState } from 'react';
import useReducedMotion from '../../hooks/useReducedMotion';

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
 * 动效：首次出现 480ms 从铺满收敛到区间；之后数据变化时区间与刻度从旧位置平滑移到新位置；reduced-motion 下直接落位。
 */
// 本次打开网页里已经演过「铺满 → 收敛」的带（memoryKey）：再进页面直接落位，与主控台进场编排
// 「每次打开网页只播第一次」同一口径（2026-09-23 复审：此前每次进主控台 / 预测页都重演一遍）。换账号清空。
const played = new Set();
if (typeof window !== 'undefined') window.addEventListener('leobms:session-end', () => played.clear());

export default function SettleBand({
  lo, p50, hi, target, min, max,
  labelP50, labelTarget, height = 44, style, memoryKey,
  // 扇形条（预测页 v10）：外层 P10–P90 浅带 + 中段 P25–P75 + 墨色 P50 + 虚线目标。不传则保持原收敛带样式。
  outerLo, outerHi, fan = false,
}) {
  const reduce = useReducedMotion();
  // 「铺满 → 收敛」是这条带的签名动作，只在首次出现时演一次；之后数据变了，
  // 区间从旧位置直接移到新位置（单调收敛）。旧实现每次数据变化都先退回 2%/2% 铺满、
  // 60ms 后再收回 —— 外扩再内收，与「单调收敛、不回弹」相悖（2026-09-23 动效 v3）。
  const [settled, setSettled] = useState(() => reduce || (memoryKey != null && played.has(memoryKey)));
  useEffect(() => {
    if (memoryKey != null) played.add(memoryKey);
    if (reduce) { setSettled(true); return undefined; }
    const t = setTimeout(() => setSettled(true), 60);
    return () => clearTimeout(t);
  }, [reduce, memoryKey]);

  const nums = [lo, p50, hi, target, outerLo, outerHi].filter((v) => v != null).map(Number).filter((n) => Number.isFinite(n));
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
  const pOutLo = pos(outerLo);
  const pOutHi = pos(outerHi);
  // 区间走 transform（translateX + scaleX），不再动 left/right：合成层完成，不触发布局
  const bandL = settled && pLo != null ? pLo : 2;
  const bandW = settled && pLo != null && pHi != null ? Math.max(0, pHi - pLo) : 96;
  const edgeOf = (p) => (p < 25 ? 'start' : p > 75 ? 'end' : 'middle');

  return (
    <div className="settle" style={{ height, ...style }} role="img"
      aria-label={`预测区间 ${lo} 至 ${hi}，最可能收在 ${p50}，目标 ${target}；推算、非对账数字`}>
      <div className="settle-axis" />
      {fan && pOutLo != null && pOutHi != null && (
        <div className="settle-outer" style={{ transform: `translateX(${settled ? pOutLo : 2}%) scaleX(${((settled ? Math.max(0, pOutHi - pOutLo) : 96) / 100).toFixed(4)})` }} />
      )}
      <div className="settle-band" style={{ transform: `translateX(${bandL}%) scaleX(${(bandW / 100).toFixed(4)})` }} />
      {/* 刻度与它的标签同住一个「滑轨」：整轨宽的透明层按百分比平移，刻度与标签一起走、永不错位 */}
      {pTg != null && (
        <div className="settle-mover" style={{ transform: `translateX(${pTg}%)` }}>
          <i className={fan ? 'settle-target settle-target-dash' : 'settle-target'} />
          {labelTarget && <span className="settle-lab settle-lab-top" data-edge={edgeOf(pTg)}>{labelTarget}</span>}
        </div>
      )}
      {pMid != null && (
        <div className="settle-mover" style={{ transform: `translateX(${pMid}%)` }}>
          <i className={fan ? 'settle-p50 settle-p50-ink' : 'settle-p50'} />
          {labelP50 && <span className="settle-lab settle-lab-btm" data-edge={edgeOf(pMid)}>{labelP50}</span>}
        </div>
      )}
    </div>
  );
}
