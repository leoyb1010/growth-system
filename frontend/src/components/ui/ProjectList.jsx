import React from 'react';
import { STATUS_COLORS } from '../../utils/constants';

/**
 * 重点工作列表（设计方案 §4.4）
 * ------------------------------------------------------------------
 * 单行化：序号 / 名称 / 状态 / 进度 / 负责人 / 到期。
 * 「下一步」这类长文本不进行内——一行塞两段文字会把表格撑成图文混排，
 * 扫读时反而找不到重点；它移到右侧详情里。
 * 风险行整行 --downWash 底纹，选中行左侧 3px --up。
 */
const dueText = (d) => {
  if (d == null) return '—';
  if (d < 0) return `逾期 ${-d} 天`;
  if (d === 0) return '今天';
  return `${d} 天`;
};

export default function ProjectList({ items = [], selectedId, onSelect, onToday }) {
  if (!items.length) {
    return <div className="pl-empty">当前视角下没有项目</div>;
  }
  return (
    <div className="pl">
      <div className="pl-head">
        <span>#</span>
        <span>名称</span>
        <span>状态</span>
        <span>进度</span>
        <span>负责人</span>
        <span className="pl-due">到期</span>
        <span />
      </div>
      {items.map((p, i) => {
        const st = STATUS_COLORS[p.status] || {};
        const d = p.days_until_due;
        const overdue = d != null && d < 0 && p.status !== '完成';
        const cls = ['pl-row'];
        if (p.status === '风险') cls.push('pl-row-risk');
        if (String(selectedId) === String(p.id)) cls.push('pl-row-on');
        return (
          <div className={cls.join(' ')} key={p.id} onClick={() => onSelect && onSelect(p)}
            role="button" tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter' && onSelect) onSelect(p); }}>
            <span className="pl-idx">{i + 1}</span>
            <span className="pl-name" title={p.name}>{p.name}</span>
            <span className="pl-status">
              <i style={{ background: st.dot || 'var(--mute)' }} />{p.status}
            </span>
            <span className="pl-prog">
              <span className="pl-prog-track">
                <i style={{ width: `${Math.max(0, Math.min(100, p.progress_pct || 0))}%`, background: st.dot || 'var(--mute)' }} />
              </span>
              <b>{p.progress_pct ?? 0}%</b>
            </span>
            <span className="pl-owner">{p.owner_name || '—'}</span>
            <span className="pl-due" style={{ color: overdue ? 'var(--down)' : 'var(--dim)' }}>{dueText(d)}</span>
            <span className="pl-act">
              {onToday && (
                <button type="button" onClick={(e) => { e.stopPropagation(); onToday(p); }}>今日更新</button>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
