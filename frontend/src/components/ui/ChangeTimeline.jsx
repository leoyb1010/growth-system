import React from 'react';

/**
 * 今日变更时间轴（设计方案 §4.2）
 * ------------------------------------------------------------------
 * 52px 时间槽 + 方点 + 连接线；行内直接给出「旧值 → 新值」，
 * 长文本字段只报"已更新"，不把整段正文塞进时间轴。
 */
const TABLE_LABEL = {
  projects: '重点工作', kpis: '指标', performances: '业绩',
  monthly_tasks: '月度工作', achievements: '季度成果',
};
const ACTION_TONE = { create: 'graphite', update: 'graphite', delete: 'down' };
const ACTION_LABEL = { create: '新增', update: '更新', delete: '删除' };

const hhmm = (iso) => {
  try {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch (e) { return '--:--'; }
};

export default function ChangeTimeline({ items = [], emptyText = '今天还没有数据变更', onOpen }) {
  if (!items.length) return <div className="tl-empty">{emptyText}</div>;

  return (
    <div className="tl">
      {items.map((c) => {
        const tone = ACTION_TONE[c.action] || 'graphite';
        return (
          <div className="tl-row" key={c.id}>
            <span className="tl-time">{hhmm(c.created_at)}</span>
            <span className="tl-dot" style={{ background: `var(--${tone})` }} />
            <div className="tl-body">
              <div className="tl-head">
                <span className="tl-kind">{TABLE_LABEL[c.table_name] || c.table_name}</span>
                <span className="tl-name">{c.record_name || `#${c.record_id}`}</span>
                <span className="tl-act">{ACTION_LABEL[c.action] || c.action}</span>
                <span className="tl-who">{c.operator_name || '—'}</span>
              </div>
              {c.diffs?.length > 0 && (
                <div className="tl-diffs">
                  {c.diffs.map((d) => (
                    <span className="tl-diff" key={d.field}>
                      <b>{d.label}</b>
                      {d.longText
                        ? <em>已更新</em>
                        : <><s>{d.from}</s><i>→</i><u>{d.to}</u></>}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {onOpen && c.table_name === 'projects' && (
              <button type="button" className="tl-go" onClick={() => onOpen(c)}>去处理</button>
            )}
          </div>
        );
      })}
    </div>
  );
}
