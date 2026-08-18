import React from 'react';

/**
 * 重点工作筛选行（设计方案 §4.4）
 * ------------------------------------------------------------------
 * 六个视角：全部 / 风险 / 临期 / 低进度 / 进行中 / 完成，当前项下 2px --up。
 * 「风险 / 临期 / 低进度」不是 status 字段，是派生条件——所以筛选在客户端做，
 * 与后端的 status 过滤并存而不冲突。
 * 右侧：列表 / 看板互斥切换 + 全部项目入口（带真实条数）。
 */
export const LENSES = [
  { key: 'all', label: '全部' },
  { key: 'risk', label: '风险' },
  { key: 'due', label: '临期' },
  { key: 'low', label: '低进度' },
  { key: 'doing', label: '进行中' },
  { key: 'done', label: '完成' },
];

/** 视角判定：与 constants 里的业务阈值保持一致，不另立标准 */
export function matchLens(p, lens) {
  if (lens === 'all') return true;
  if (lens === 'risk') return p.status === '风险';
  if (lens === 'done') return p.status === '完成';
  if (lens === 'doing') return p.status === '进行中' || p.status === '合作中';
  if (lens === 'due') {
    const d = p.days_until_due;
    return p.status !== '完成' && d != null && d <= 7;
  }
  if (lens === 'low') {
    return p.status !== '完成' && (p.progress_pct ?? 0) < 60;
  }
  return true;
}

export default function ProjectFilterBar({
  lens, onLens, counts = {}, view, onView, total = 0, onOpenAll,
}) {
  return (
    <div className="pfb">
      <div className="pfb-lenses">
        {LENSES.map((l) => (
          <button type="button" key={l.key}
            className={lens === l.key ? 'pfb-lens pfb-lens-on' : 'pfb-lens'}
            onClick={() => onLens(l.key)}>
            {l.label}
            <span className="pfb-count">{counts[l.key] ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="pfb-right">
        <div className="pfb-view">
          <button type="button" className={view === 'list' ? 'on' : ''} onClick={() => onView('list')}>列表</button>
          <button type="button" className={view === 'kanban' ? 'on' : ''} onClick={() => onView('kanban')}>看板</button>
        </div>
        <button type="button" className="pfb-all" onClick={onOpenAll}>全部项目 {total}</button>
      </div>
    </div>
  );
}
