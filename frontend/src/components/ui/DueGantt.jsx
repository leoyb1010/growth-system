import React from 'react';
import { STATUS_COLORS } from '../../utils/constants';

/**
 * 到期甘特（内联 SVG + CSS）
 * ------------------------------------------------------------------
 * 设计方案 §4.1-4。关键实现约束（方案 §5-3、§5-4）：
 *  · 刻度与条用同一个 posOf() 定位，不能一边 space-between 均分、一边按比例
 *  · 到期文字放右侧独立定宽列，不压在条上
 *  · 逾期条从到期日画到今天线，长度即"拖了多久"
 *  · 窄屏做减法：只留 今天 / 中点 / 末点 三个刻度，不缩字号硬塞
 */
const DAY = 86400000;

export default function DueGantt({ items = [], nearDays = 14, windowKind = 'near', narrow = false }) {
  if (!items.length) {
    return <div className="gantt-empty">当前范围内没有待到期的重点工作</div>;
  }

  const days = items.map((p) => Number(p.days_until));
  const minD = Math.min(0, ...days);
  const maxD = Math.max(nearDays, ...days);
  const span = Math.max(1, maxD - minD);
  const posOf = (d) => ((d - minD) / span) * 100;   // 条与刻度共用
  const todayX = posOf(0);

  // 刻度随跨度自适应：跨度小时按周给（今天/+7/+14 是决策关心的节点），
  // 跨度一大就改等分——否则 +7 和 +14 会挤在轴的最左端叠成一团。
  // 窄屏进一步做减法（方案 §5-7：减刻度，不缩字号）。
  const wide = span > 30;
  const raw = narrow
    ? [minD, Math.round((minD + maxD) / 2), maxD]
    : wide
      ? [minD, 0, Math.round(maxD / 3), Math.round((maxD * 2) / 3), maxD]
      : [minD, 0, 7, 14, maxD];
  const ticks = Array.from(new Set(raw))
    .filter((d) => d >= minD && d <= maxD)
    .sort((a, b) => a - b)
    // 相邻刻度间距不足 9% 时丢掉后一个，避免标签压字
    .filter((d, i, arr) => i === 0 || d === 0 || posOf(d) - posOf(arr[i - 1]) > 9);

  const label = (d) => (d === 0 ? '今天' : d > 0 ? `+${d} 天` : `${d} 天`);

  return (
    <div className="gantt">
      <div className="gantt-scale">
        <span className="gantt-colhead">重点工作</span>
        <div className="gantt-scale-track">
          {ticks.map((d) => (
            <span key={d} className={d === 0 ? 'gantt-tick gantt-tick-today' : 'gantt-tick'}
              style={{ left: `${posOf(d)}%` }}>
              <i />{label(d)}
            </span>
          ))}
        </div>
        <span className="gantt-colhead gantt-colhead-r">进度</span>
        <span className="gantt-colhead gantt-colhead-r">距到期</span>
      </div>

      {items.map((p) => {
        const d = Number(p.days_until);
        const overdue = d < 0;
        // 逾期：从到期日画到今天；未逾期：从今天画到到期日
        const left = overdue ? posOf(d) : todayX;
        const right = overdue ? todayX : posOf(d);
        const width = Math.max(0.8, right - left);
        // 条的含义是「从今天到到期日还有多长」，正常态是中性信息，不是好坏。
        // 石墨/黑色系图形被用户明确否掉（"做生意的哪有配黑色的"），
        // 正常态用「接近」档浅红，只有临期(≤7 天)与逾期才切到风险绿。
        const tone = overdue ? 'down' : d <= 7 ? 'downSoft' : 'upSoft';
        const st = STATUS_COLORS[p.status];

        return (
          <div className="gantt-row" key={p.id} title={`${p.name} · ${p.due_date}`}>
            <div className="gantt-name">
              <i className="gantt-dot" style={{ background: st?.dot || 'var(--mute)' }} />
              <span>{p.name}</span>
            </div>
            <div className="gantt-track">
              <span className="gantt-today-line" style={{ left: `${todayX}%` }} />
              {/* 条只表达时间跨度。曾经在条内叠过进度百分比，但条长代表"还剩多久"、
                  叠层代表"做到哪了"，两个量纲画在同一条上会被读成"时间已过半"，故移除。
                  进度改用右侧独立的百分比列。 */}
              <span className="gantt-bar" style={{ left: `${left}%`, width: `${width}%`, background: `var(--${tone})` }} />
            </div>
            {/* 到期与进度各占独立定宽列，都不压条 */}
            <div className="gantt-pct">{p.progress_pct != null ? `${p.progress_pct}%` : '—'}</div>
            <div className="gantt-due" style={{ color: overdue ? 'var(--down)' : 'var(--dim)' }}
              title={p.days_running != null ? `已进行 ${p.days_running} 天` : ''}>
              {overdue ? `逾期 ${-d} 天` : d === 0 ? '今天' : `还剩 ${d} 天`}
            </div>
          </div>
        );
      })}

      <div className="gantt-note">
        {windowKind === 'upcoming'
          ? `未来 ${nearDays} 天无到期项 · 显示最近到期的 ${items.length} 项，最远 ${items[items.length - 1]?.due_date}`
          : `已逾期 + 未来 ${nearDays} 天到期 · 共 ${items.length} 项`}
        {' · 条从今天画到到期日，越长离到期越远；逾期的画在今天线左侧'}
      </div>
    </div>
  );
}
