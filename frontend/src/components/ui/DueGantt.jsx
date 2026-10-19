import { isContinuous, operatingStatusOf } from '../../utils/projectManagement';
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
 *
 * variant="cockpit"（驾驶舱环廊式升级 · 2026-09-05；2026-09-06 按用户反馈重排）：
 *  · 9/5 版把名称、天数、进度都写在条里，条从今天线起画——名字压着红线、短条装不下字、
 *    七八条同长的灰条叠成一块（用户：「挤压重叠」）。
 *  · 现在四列：名称（状态点 + 名字，省略号）| 轨道（今天呼吸红线 + 条，只表达时间跨度）| 进度 | 距到期。
 *    条 10px 高、左缘 3px 语义色（≤3 天 down、≤7 天 downSoft、其余 graphite），逾期从到期日画到今天线；
 *    刻度只在轨道列上方，按天格铺、每隔 k 天标一个日期，今天红字。
 * 刻度与条共用同一个 posOf，两套变体口径一致。
 */
export default function DueGantt({ items = [], nearDays = 14, windowKind = 'near', narrow = false, variant = 'default' }) {
  if (!items.length) {
    return variant === 'cockpit'
      ? <div className="ck-tl-empty">当前范围内没有待到期的重点工作</div>
      : <div className="gantt-empty">当前范围内没有待到期的重点工作</div>;
  }

  const days = items.map((p) => Number(p.days_until));
  const minD = Math.min(0, ...days);
  const maxD = Math.max(nearDays, ...days);
  const span = Math.max(1, maxD - minD);

  if (variant === 'cockpit') {
    // 天格：从 minD 到 maxD 共 cells 格；位置取格中心，今天线与条同一口径
    const cells = span + 1;
    const posOf = (d) => ((d - minD + 0.5) / cells) * 100;
    const todayX = posOf(0);
    const labelEvery = cells <= 16 ? 2 : Math.ceil(cells / 8);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const label = (d) => {
      const t = new Date(today); t.setDate(t.getDate() + d);
      return `${t.getMonth() + 1}/${t.getDate()}`;
    };
    const note = windowKind === 'upcoming'
      ? `未来 ${nearDays} 天无到期项 · 显示最近到期的 ${items.length} 项，最远 ${items[items.length - 1]?.due_date}`
      : `已逾期 + 未来 ${nearDays} 天到期 · 共 ${items.length} 项`;
    return (
      <div className="ck-tl">
        <div className="ck-tl-head">
          <span className="ck-tl-col">重点工作</span>
          <div className="ck-tl-axis" aria-hidden="true">
            {Array.from({ length: cells }, (_, i) => {
              const d = minD + i;
              const show = d === 0 || (d !== 0 && i % labelEvery === 0 && Math.abs(d) >= labelEvery);
              if (!show) return null;
              return (
                <span key={d} className={d === 0 ? 'ck-tl-tick ck-tl-tick-today' : 'ck-tl-tick'} style={{ left: `${posOf(d)}%` }}>{d === 0 ? '今天' : label(d)}</span>
              );
            })}
          </div>
          <span className="ck-tl-col ck-tl-col-r">进度</span>
          <span className="ck-tl-col ck-tl-col-r">距到期</span>
        </div>
        <div className="ck-tl-rows">
          {items.map((p) => {
            const d = Number(p.days_until);
            const overdue = d < 0;
            const left = overdue ? posOf(d) : todayX;
            const right = overdue ? todayX : posOf(d);
            const width = Math.max(0.8, right - left);
            const tone = overdue || d <= 3 ? 'down' : d <= 7 ? 'downSoft' : 'graphite';
            const st = STATUS_COLORS[p.status];
            const dueText = overdue ? `逾期 ${-d} 天` : d === 0 ? '今天' : `${d} 天`;
            return (
              <div className="ck-tl-row" key={p.id} title={`${p.name} · ${p.due_date}${p.owner_name ? ` · ${p.owner_name}` : ''}`}>
                <span className="ck-tl-name"><i style={{ background: st?.dot || 'var(--mute)' }} /><span>{p.name}</span></span>
                <span className="ck-tl-track">
                  <i className="ck-tl-today" style={{ left: `${todayX}%` }} />
                  <span className={`ck-tl-bar ck-tl-bar-${tone}${overdue ? ' ck-tl-bar-over' : ''}`} style={{ left: `${left}%`, width: `${width}%` }} />
                </span>
                <span className="ck-tl-pct">{isContinuous(p) ? operatingStatusOf(p) : p.progress_pct != null ? `${p.progress_pct}%` : '—'}</span>
                <span className={`ck-tl-due ck-tl-due-${tone}`}>{dueText}</span>
              </div>
            );
          })}
        </div>
        <div className="ck-tl-note">{note} · 条从今天画到到期日，越长离到期越远；逾期的画在今天线左侧</div>
      </div>
    );
  }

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
            <div className="gantt-pct">{isContinuous(p) ? operatingStatusOf(p) : p.progress_pct != null ? `${p.progress_pct}%` : '—'}</div>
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
