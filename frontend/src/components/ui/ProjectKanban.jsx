import React from 'react';
import { isContinuous, goalPctOf, projectMetricText, operatingStatusOf, operatingToneOf } from '../../utils/projectManagement';
import { projectBarTone } from '../../utils/constants';
import { freshText, isStale, dueShort, dueTip, isOverdue, timeProgressOf, showTick, pctOf } from '../../utils/projectTime';

/**
 * 重点工作看板（设计方案 §4.4；2026-10 改版：与列表同一套进度条语言）
 * ------------------------------------------------------------------
 * 五列：风险 / 临期 / 低进度 / 进行中 / 完成，列头 2px 语义色下框。
 * 这五列不是「状态」的五个值 —— 临期与低进度是派生条件，一个项目可能同时满足多条，
 * 因此按严重度只落到最靠前的一列，避免同一项重复出现。
 *
 * 卡片：名称 + 进度条（projectBarTone 着色 + 时间进度刻度，与列表一致）+ 负责人 / 到期 / 更新于。
 * 卡片本身是 <div>，里面两个并列的真按钮：名称（打开详情）与悬停出现的「更新」—— 不嵌套可交互元素。
 */
const COLS = [
  { key: 'risk', label: '风险', tone: 'down' },
  { key: 'due', label: '临期', tone: 'downSoft' },
  { key: 'low', label: '需关注', tone: 'downSoft' },
  { key: 'doing', label: '进行中', tone: 'upSoft' },
  { key: 'done', label: '完成', tone: 'up' },
];

/** 严重度优先：风险（含阻塞中）> 临期 > 低进度 > 进行中 > 完成，一项只进一列 */
export function colOf(p) {
  if (p.status === '完成') return 'done';
  if (isContinuous(p)) { const st = operatingStatusOf(p); if (st === '阻塞中') return 'risk'; if (st === '需关注') return 'low'; return 'doing'; }
  if (p.status === '风险' || p.status === '阻塞中') return 'risk';
  const d = p.days_until_due;
  if (d != null && d <= 7) return 'due';
  if ((p.progress_pct ?? 0) < 60) return 'low';
  return 'doing';
}

export default function ProjectKanban({ items = [], onSelect, onToday, id }) {
  const buckets = {};
  COLS.forEach((c) => { buckets[c.key] = []; });
  items.forEach((p) => { buckets[colOf(p)].push(p); });

  const openCard = (e, p) => {
    if (e.target.closest && e.target.closest('button, a')) return;
    if (onSelect) onSelect(p);
  };

  return (
    <div className="pk" id={id} role="region" aria-label="项目看板">
      {COLS.map((c) => (
        <div className="pk-col" key={c.key}>
          <div className="pk-head" style={{ borderBottomColor: `var(--${c.tone})` }}>
            {c.label}<span>{buckets[c.key].length}</span>
          </div>
          <div className="pk-body">
            {buckets[c.key].length === 0
              ? <div className="pk-none">—</div>
              : buckets[c.key].map((p) => {
                const continuous = isContinuous(p);
                const pct = continuous ? goalPctOf(p) : pctOf(p);
                const tp = timeProgressOf(p);
                const stale = isStale(p);
                return (
                  <div className={stale ? 'pk-card pk-card-stale' : 'pk-card'} key={p.id} onClick={(e) => openCard(e, p)}>
                    <button type="button" className="pk-name" title={p.name} onClick={() => onSelect && onSelect(p)}>{p.name}</button>
                    {continuous && <span className="pk-meta"><em>{operatingStatusOf(p)}</em><b>{projectMetricText(p)}</b></span>}
                    <span className="pk-track" title={continuous ? projectMetricText(p) : tp != null ? `进度 ${pct}% · 时间进度 ${Math.round(tp)}%` : `进度 ${pct}%`}>
                      <i style={{ width: `${Math.max(0, Math.min(100, pct || 0))}%`, background: `var(--${continuous ? operatingToneOf(p) : projectBarTone(p)})` }} />
                      {!continuous && showTick(p) ? <u style={{ left: `${tp}%` }} /> : null}
                    </span>
                    <span className="pk-meta">
                      <em>{p.owner_name || '未指派'}</em>
                      <b className={isOverdue(p) ? 'pk-over' : ''} title={dueTip(p)}>{continuous ? p.action_due_date ? `${dueShort(p.action_due_date)} 动作截止` : '未设动作日期' : p.due_date ? dueShort(p.due_date) : '未设到期'}</b>
                    </span>
                    {continuous && <div className="op-next-cell">{p.next_action || '待补充下一步动作'}</div>}
                    <span className="pk-foot">
                      <span className={stale ? 'pk-fresh pk-fresh-stale' : 'pk-fresh'}>{p.updated_at ? `${freshText(p.updated_at)}更新` : ''}</span>
                      {onToday && p.status !== '完成' ? (
                        <button type="button" className="pk-upd" aria-label={`更新「${p.name}」`} onClick={() => onToday(p)}>更新</button>
                      ) : null}
                    </span>
                  </div>
                );
              })}
          </div>
        </div>
      ))}
    </div>
  );
}
