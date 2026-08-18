import React from 'react';
import { STATUS_COLORS } from '../../utils/constants';

/**
 * 本周主决策区（设计方案 §4.2）
 * ------------------------------------------------------------------
 * 设计稿这里放的是「影响金额」大数字，但本系统的项目表没有金额字段
 * （只有进度、状态、到期、负责人），编一个金额出来是假数据。
 * 改用同样决定优先级、且确实存在的量：距到期天数作大数字，进度条在其下。
 *
 * 右侧「同级待解决」窄栏列出同优先级的其余项，避免主决策区被列表淹没。
 */
const dueTone = (d) => (d == null ? 'graphite' : d < 0 ? 'down' : d <= 7 ? 'downSoft' : 'graphite');

export default function DecisionCard({ item, peers = [], onOpen, onDetail }) {
  if (!item) {
    return <div className="dc-empty">本周没有必须立刻处理的重点工作</div>;
  }
  const d = item.days_until_due;
  const tone = item.status === '风险' ? 'down' : dueTone(d);
  const st = STATUS_COLORS[item.status] || {};

  return (
    <div className="dc">
      <div className="dc-main">
        <div className="dc-tags">
          <span className="dc-tag" style={{ background: st.dot || 'var(--mute)' }}>{item.status}</span>
          {item.priority && <span className="dc-tag dc-tag-plain">{item.priority}优先级</span>}
          <span className="dc-dept">{item.Department?.name || item.dept_name || '—'} · {item.owner_name || '未指派'}</span>
        </div>

        <h3 className="dc-title">{item.name}</h3>

        <div className="dc-metric">
          <span className="dc-num" style={{ color: `var(--${tone})` }}>
            {d == null ? '—' : d < 0 ? -d : d}
          </span>
          <span className="dc-num-unit">
            {d == null ? '未设到期' : d < 0 ? '天 · 已逾期' : '天后到期'}
          </span>
        </div>

        <div className="dc-prog">
          <div className="dc-prog-track">
            <i style={{ width: `${Math.max(0, Math.min(100, item.progress_pct || 0))}%`, background: `var(--${tone})` }} />
          </div>
          <span className="dc-prog-txt">{item.progress_pct ?? 0}%</span>
        </div>

        {item.next_step || item.next_action ? (
          <div className="dc-next">
            <span className="dc-next-k">下一步</span>
            <span className="dc-next-v">{item.next_step || item.next_action}</span>
          </div>
        ) : (
          <div className="dc-next dc-next-missing">
            <span className="dc-next-k">下一步</span>
            <span className="dc-next-v">未填写 —— 这项要推动，先把下一步写清楚</span>
          </div>
        )}

        <div className="dc-actions">
          <button type="button" className="dc-btn dc-btn-primary" onClick={() => onOpen && onOpen(item)}>更新进展</button>
          <button type="button" className="dc-btn" onClick={() => onDetail && onDetail(item)}>查看详情</button>
        </div>
      </div>

      <aside className="dc-peers">
        <div className="dc-peers-title">同级待解决 {peers.length}</div>
        {peers.length === 0 ? (
          <div className="dc-peers-empty">没有其他待解决项</div>
        ) : peers.map((p) => (
          <button type="button" className="dc-peer" key={p.id} onClick={() => onDetail && onDetail(p)}>
            <i style={{ background: (STATUS_COLORS[p.status] || {}).dot || 'var(--mute)' }} />
            <span className="dc-peer-n">{p.name}</span>
            <span className="dc-peer-s">
              {p.days_until_due == null ? '未设到期'
                : p.days_until_due < 0 ? `逾期${-p.days_until_due}天` : `${p.days_until_due}天后`}
              {' · '}{p.progress_pct ?? 0}%
            </span>
          </button>
        ))}
      </aside>
    </div>
  );
}
