import React from 'react';
import { STATUS_COLORS } from '../../utils/constants';

/**
 * 重点工作看板（设计方案 §4.4）
 * ------------------------------------------------------------------
 * 五列：风险 / 临期 / 低进度 / 进行中 / 完成，列头 2px 语义色下框。
 * 注意这五列不是「状态」的五个值 —— 临期与低进度是派生条件，
 * 一个项目可能同时满足多条，因此按严重度只落到最靠前的一列，避免同一项重复出现。
 * 卡片只放：名称 + 进度条 + 负责人 + 到期，不放长文本。
 */
const COLS = [
  { key: 'risk', label: '风险', tone: 'down' },
  { key: 'due', label: '临期', tone: 'downSoft' },
  { key: 'low', label: '低进度', tone: 'downSoft' },
  { key: 'doing', label: '进行中', tone: 'graphite' },
  { key: 'done', label: '完成', tone: 'up' },
];

/** 严重度优先：风险 > 临期 > 低进度 > 进行中 > 完成，一项只进一列 */
function colOf(p) {
  if (p.status === '完成') return 'done';
  if (p.status === '风险') return 'risk';
  const d = p.days_until_due;
  if (d != null && d <= 7) return 'due';
  if ((p.progress_pct ?? 0) < 60) return 'low';
  return 'doing';
}

const dueText = (d) => (d == null ? '未设到期' : d < 0 ? `逾期 ${-d} 天` : d === 0 ? '今天到期' : `${d} 天后`);

export default function ProjectKanban({ items = [], onSelect }) {
  const buckets = {};
  COLS.forEach((c) => { buckets[c.key] = []; });
  items.forEach((p) => { buckets[colOf(p)].push(p); });

  return (
    <div className="pk">
      {COLS.map((c) => (
        <div className="pk-col" key={c.key}>
          <div className="pk-head" style={{ borderBottomColor: `var(--${c.tone})` }}>
            {c.label}<span>{buckets[c.key].length}</span>
          </div>
          <div className="pk-body">
            {buckets[c.key].length === 0
              ? <div className="pk-none">—</div>
              : buckets[c.key].map((p) => {
                const st = STATUS_COLORS[p.status] || {};
                return (
                  <button type="button" className="pk-card" key={p.id} onClick={() => onSelect && onSelect(p)}>
                    <span className="pk-name" title={p.name}>{p.name}</span>
                    <span className="pk-track">
                      <i style={{ width: `${Math.max(0, Math.min(100, p.progress_pct || 0))}%`, background: st.dot || 'var(--mute)' }} />
                    </span>
                    <span className="pk-meta">
                      <em>{p.owner_name || '未指派'}</em>
                      <b>{dueText(p.days_until_due)}</b>
                    </span>
                  </button>
                );
              })}
          </div>
        </div>
      ))}
    </div>
  );
}
