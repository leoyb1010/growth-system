import React from 'react';

/**
 * 四季度分组柱
 * ------------------------------------------------------------------
 * 2026-08-18 重画。上一版的三个毛病（用户批注）：
 *   1) 柱子横向拉满 —— SVG 用了 preserveAspectRatio="none"，1680px 下每根柱子
 *      被拉到 340px 宽、132px 高，成了一堵墙；
 *   2) 图里没有数字，要看下面的表再回头对柱子，等于靠比大小猜；
 *   3) 四种色块只能去底部图例里查，读一次图要来回三趟。
 *
 * 现在：柱子定宽（不随容器变胖），数值直接标在柱顶，目标线自带「目标 X」标签，
 * 实际/预测在柱子旁边直接写字，不再依赖图例。
 * 改用 div + CSS 而不是 SVG：文字不会被 viewBox 缩放糊掉，配色直接吃设计令牌。
 *
 * 保留的判断：不用折线。季度目标之间没有连续性，连成线会读出并不存在的趋势。
 */
const H = 176;            // 整格高度(px)
const TOP_ROOM = 26;      // 顶部留给柱顶数值的空间；柱子只在下方 H-TOP_ROOM 里生长
const PLOT_H = H - TOP_ROOM;
const LABEL_H = 15;       // 一行数值标签占的高度：两个标签的底边距离小于它就会压在一起

const fmtNum = (v) => (v == null ? '—'
  : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 }));

export default function QuarterBars({ items = [], unit = '万元', currentActual = null, baseItems = null }) {
  if (!items.length) return null;

  const vals = items.flatMap((p) => [p.value, p.target, p.p75, p.p25]).filter((v) => v != null);
  const max = Math.max(1, ...vals) * 1.1;
  const pct = (v) => `${Math.max(0, Math.min(100, ((Number(v) || 0) / max) * 100))}%`;

  return (
    <div className="qb">
      <div className="qb-grid">
        {items.map((p) => {
          const isCur = !!p.is_current;
          const isDone = !!p.is_actual;
          const actual = isDone ? p.value : (isCur ? currentActual : null);
          const forecast = isDone ? null : p.value;
          // 因素调整后与中性基线的差
          const bq = Array.isArray(baseItems) ? baseItems.find((x) => x.quarter === p.quarter) : null;
          const delta = (!isDone && bq && bq.value != null) ? p.value - bq.value : null;
          // 已结季用实际判；进行中/未来季只能用预测判，标签必须写明「预测」，
          // 否则 Q3 至今 1,451 / 目标 2,216 却挂着「达标」，读的人会以为已经拿到了。
          const judgeVal = isDone ? p.value : forecast;
          const hitTarget = p.target > 0 && judgeVal != null && judgeVal >= p.target;
          const judgeText = p.target > 0 && judgeVal != null
            ? `${isDone ? '' : '预测'}${hitTarget ? '达标' : '未达标'}` : null;

          // 标签避让（2026-09-23）：本季的「至今」「预测」「目标」三个标签此前各按自己的数值定位，
          // 数值接近时叠成「2,646 2,368目标 2,216」一团。这里按像素算一遍：
          //   · 至今与预测挨太近 → 至今的数写进实心柱顶内侧（白字）；柱太矮放不下就把预测往上让一行；
          //   · 目标标签与任何一个数值挨太近 → 挪到柱下与季度名同一行（虚线仍在图里）。
          const y = (v) => Math.max(0, Math.min(PLOT_H, ((Number(v) || 0) / max) * PLOT_H));
          let fcB = forecast != null ? y(Math.max(forecast, p.p75 ?? 0)) + 4 : null;
          const acB = actual != null ? y(actual) + 4 : null;
          let acInside = false;
          if (fcB != null && acB != null && Math.abs(fcB - acB) < LABEL_H) {
            if (y(actual) >= 36) acInside = true;
            else fcB = acB + LABEL_H;
          }
          const tgB = p.target > 0 ? y(p.target) + 2 : null;
          const near = (b) => b != null && tgB != null && Math.abs(b - tgB) < LABEL_H;
          const targetInFoot = tgB != null && (near(fcB) || (!acInside && near(acB)) || (acInside && near(y(actual) - 16)));

          return (
            <div className={isCur ? 'qb-col qb-col-cur' : 'qb-col'} key={p.quarter}>
              <div className="qb-plot" style={{ height: H }}>
                {/* 柱子画在 .qb-area 里而不是直接挂 .qb-plot：绝对定位元素的百分比高度
                    是按「包含块的 padding box」算的，直接给 .qb-plot 加 padding-top
                    并不会把柱子压下来，最高的柱子仍会把数值顶出画布。 */}
                <div className="qb-area" style={{ top: TOP_ROOM }}>
                {/* 目标：本季独立虚线刻度，不与相邻季连线；标签直接挂在线上 */}
                {p.target > 0 && (
                  <div className="qb-target" style={{ bottom: pct(p.target) }}>
                    {!targetInFoot && <span>目标 {fmtNum(p.target)}</span>}
                  </div>
                )}
                {/* 预测：描边柱 + 柱顶数值 */}
                {forecast != null && (
                  <div className="qb-bar qb-bar-fc" style={{ height: pct(forecast) }}>
                    <span className="qb-tag">预测</span>
                  </div>
                )}
                {/* 预测数值单独定位在 max(P50, P75) 之上：误差棒的上沿比柱顶高，
                    挂在柱顶会被竖线穿过去（上一版就是这个毛病）。 */}
                {forecast != null && (
                  <b className="qb-val qb-val-fc" style={{ bottom: `${fcB - 4}px` }}>
                    {fmtNum(forecast)}
                    {delta != null && Math.abs(delta) >= 0.5 && (
                      <em style={{ color: delta > 0 ? 'var(--up)' : 'var(--down)' }}>
                        {delta > 0 ? '+' : ''}{fmtNum(delta)}
                      </em>
                    )}
                  </b>
                )}
                {/* P25–P75 用误差棒：色块会把预测柱整个包住，读起来像柱子本身的颜色 */}
                {p.p25 != null && p.p75 != null && (
                  <div className="qb-band" style={{ bottom: pct(p.p25), height: `calc(${pct(p.p75)} - ${pct(p.p25)})` }}>
                    <i /><u />
                  </div>
                )}
                {/* 实际：实心柱 + 柱顶数值 */}
                {actual != null && (
                  <div className="qb-bar qb-bar-ac" style={{ height: pct(actual) }}>
                    <span className="qb-tag">{isCur ? '至今' : '实际'}</span>
                  </div>
                )}
                {actual != null && (
                  acInside
                    ? <b className="qb-val qb-val-in" style={{ bottom: `${Math.max(0, y(actual) - 17)}px` }}>{fmtNum(actual)}</b>
                    : <b className="qb-val" style={{ bottom: `${acB - 4}px` }}>{fmtNum(actual)}</b>
                )}
                </div>
              </div>
              <div className="qb-foot">
                <span className={isCur ? 'qb-q qb-q-cur' : 'qb-q'}>{p.quarter}</span>
                {targetInFoot && <span className="qb-target-foot">目标 {fmtNum(p.target)}</span>}
                {judgeText && (
                  <span className={hitTarget ? 'qb-judge qb-judge-hit' : 'qb-judge'}>{judgeText}</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <div className="qb-legend">
        <span><i className="qb-k-actual" />实心＝实际</span>
        <span><i className="qb-k-forecast" />描边＝预测</span>
        <span><i className="qb-k-band" />竖线＝预测区间</span>
        <span><i className="qb-k-target" />虚线＝季度目标</span>
        <span className="qb-unit">单位：{unit} / 季</span>
      </div>
    </div>
  );
}
