import React from 'react';

/**
 * 四季度分组柱（设计方案 §4.3 主图）
 * ------------------------------------------------------------------
 * 为什么不用折线：折线会把「季度目标」连成一条曲线，但季度目标之间并没有连续性，
 * 连起来会读出根本不存在的"目标在上升/下降"的趋势；而实际与预测同处一条折线上时，
 * 已结季度与未来季度的可信度差异也被抹平了。
 *
 * 每季一格：
 *   · 已结季度：实际实心柱（--ink）
 *   · 当前季：实际实心柱（至今）+ 收官预测描边柱，两者叠画在同一格，一眼看出还差多少
 *   · 未来季：预测描边柱（--upWash 填充 + --upSoft 边框）+ 柱内 P25–P75 分位带
 *   · 目标：每季一条独立虚线刻度，不连线
 * 当前季整格底色 --sel、季名 --up。
 */
const H = 132;           // 绘图区高度
const PAD_TOP = 10;

const fmtNum = (v) => (v == null ? '—'
  : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 }));

export default function QuarterBars({ items = [], unit = '万元', currentActual = null, baseItems = null }) {
  if (!items.length) return null;

  const vals = items.flatMap((p) => [p.value, p.target, p.p75, p.p25]).filter((v) => v != null);
  const max = Math.max(1, ...vals) * 1.12;
  const y = (v) => PAD_TOP + (1 - (Number(v) || 0) / max) * (H - PAD_TOP);
  const h = (v) => Math.max(0, H - y(v));

  return (
    <div className="qb">
      <div className="qb-grid">
        {items.map((p) => {
          const isCur = !!p.is_current;
          const isDone = !!p.is_actual;
          // 当前季：实际是「至今」，预测是收官；两者同格叠画
          const actual = isDone ? p.value : (isCur ? currentActual : null);
          const forecast = isDone ? null : p.value;

          return (
            <div className={isCur ? 'qb-col qb-col-cur' : 'qb-col'} key={p.quarter}>
              <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" className="qb-svg"
                role="img" aria-label={`${p.quarter} ${isDone ? '实际' : '预测'} ${fmtNum(p.value)} ${unit}`}>
                {/* 预测描边柱在后，实际实心柱在前，宽度错开以免完全遮挡 */}
                {forecast != null && (
                  <rect x="16" y={y(forecast)} width="68" height={h(forecast)}
                    fill="var(--upWash)" stroke="var(--upSoft)" strokeWidth="1"
                    vectorEffect="non-scaling-stroke" />
                )}
                {/* P25–P75 用误差棒而不是色块：色块会把预测柱整个包住，
                    读起来像"柱子就是这个颜色"，看不出那是区间。 */}
                {p.p25 != null && p.p75 != null && (
                  <g stroke="var(--upSoft)" strokeWidth="1.5" vectorEffect="non-scaling-stroke">
                    <line x1="50" y1={y(p.p75)} x2="50" y2={y(p.p25)} />
                    <line x1="38" y1={y(p.p75)} x2="62" y2={y(p.p75)} />
                    <line x1="38" y1={y(p.p25)} x2="62" y2={y(p.p25)} />
                  </g>
                )}
                {actual != null && (
                  <rect x="30" y={y(actual)} width="40" height={h(actual)} fill="var(--up)" />
                )}
                {/* 目标：本季独立虚线刻度，不与相邻季连线 */}
                {p.target > 0 && (
                  <line x1="8" y1={y(p.target)} x2="92" y2={y(p.target)}
                    stroke="var(--graphite)" strokeWidth="1.5" strokeDasharray="5 4"
                    vectorEffect="non-scaling-stroke" />
                )}
              </svg>

              <div className="qb-meta">
                <div className={isCur ? 'qb-q qb-q-cur' : 'qb-q'}>{p.quarter}</div>
                <div className="qb-line">
                  <span>实际</span>
                  <b>{actual == null ? '—' : fmtNum(actual)}{isCur && actual != null ? ' 至今' : ''}</b>
                </div>
                <div className="qb-line">
                  <span>预测</span>
                  <b>{isDone ? '—' : fmtNum(p.value)}
                    {(() => {
                      // 因素调整后：与中性基线的差
                      const bq = Array.isArray(baseItems) ? baseItems.find((x) => x.quarter === p.quarter) : null;
                      if (isDone || !bq || bq.value == null) return null;
                      const d = p.value - bq.value;
                      if (Math.abs(d) < 0.5) return null;
                      return <em style={{ color: d > 0 ? 'var(--up)' : 'var(--down)' }}> {d > 0 ? '+' : ''}{fmtNum(d)}</em>;
                    })()}
                  </b>
                </div>
                <div className="qb-line">
                  <span>目标</span>
                  <b>{p.target > 0 ? fmtNum(p.target) : '—'}</b>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="qb-legend">
        <span><i className="qb-k-actual" />实际</span>
        <span><i className="qb-k-forecast" />预测</span>
        <span><i className="qb-k-band" />P25–P75 区间</span>
        <span><i className="qb-k-target" />季度目标</span>
        <span className="qb-unit">单位：{unit} / 季</span>
      </div>
    </div>
  );
}
