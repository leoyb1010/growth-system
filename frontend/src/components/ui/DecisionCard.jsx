import React from 'react';
import { isContinuous, goalPctOf, projectMetricText, operatingStatusOf } from '../../utils/projectManagement';
import { STATUS_COLORS, projectBarTone, statusTextColor } from '../../utils/constants';

/**
 * 本周主决策区（设计方案 §4.2；2026-09-04 去堆叠改版）
 * ------------------------------------------------------------------
 * 设计稿这里放的是「影响金额」大数字，但本系统的项目表没有金额字段
 * （只有进度、状态、到期、负责人），编一个金额出来是假数据。
 * 改用同样决定优先级、且确实存在的量：距到期天数作大数字，进度条在其下。
 *
 * 同级待解决原来是右侧 210px 窄栏：10 行挤在窄栏里把整张卡撑到 400px，
 * 主角区下半是空白（用户 9/3 指出的「堆叠」）。现在主角在上、队列在下，
 * 队列每行把原因 / 到期 / 进度摆成列，点行直接更新。
 */

const daysAgo = (iso) => {
  if (!iso) return '从未';
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  return d <= 0 ? '今天' : `${d} 天前`;
};
const dueText = (d) => (d == null ? '未设到期' : d < 0 ? `逾期 ${-d} 天` : d === 0 ? '今天到期' : `${d} 天后`);

export default function DecisionCard({ item, peers = [], onOpen, onDetail }) {
  if (!item) {
    return <div className="dc-empty">本周没有必须立刻处理的重点工作</div>;
  }
  const d = item.days_until_due;
  // 条色统一走 projectBarTone；到期远近只影响天数文案的颜色，不影响进度条
  const tone = projectBarTone(item);
  // 天数大字按「到期紧迫度」上色：逾期风险绿、7 天内浅绿、其余正文色。它和进度条回答的是两个问题
  const dueColor = d == null ? 'var(--dim)' : d < 0 ? 'var(--down)' : d <= 7 ? 'var(--downSoft)' : 'var(--ink)';

  return (
    <div className={peers.length ? 'dc' : 'dc dc-solo'}>
      <div className="dc-main">
        <div className="dc-tags">
          <span className="dc-tag" style={{ color: statusTextColor(item.status) }}>{operatingStatusOf(item)}</span>
          {item.priority && <span className="dc-tag dc-tag-plain">{item.priority}优先级</span>}
          {(item._reasons || []).map((r, i) => <span className="dc-tag" key={i} style={{ color: r.color }}>{r.text}</span>)}
          <span className="dc-dept">{item.Department?.name || item.dept_name || '—'} · {item.owner_name || '未指派'}</span>
        </div>

        <h3 className="dc-title">{item.name}</h3>

        <div className="dc-metric">
          <span className="dc-num" style={{ color: dueColor }}>
            {d == null ? '—' : d < 0 ? -d : d}
          </span>
          <span className="dc-num-unit">
            {d == null ? '未设到期' : d < 0 ? '天 · 已逾期' : '天后到期'}
          </span>
        </div>

        <div className="dc-prog">
          <div className="dc-prog-track">
            <i style={{ width: `${Math.max(0, Math.min(100, goalPctOf(item) || 0))}%`, background: `var(--${tone})` }} />
          </div>
          <span className="dc-prog-txt">{isContinuous(item) ? projectMetricText(item) : `${item.progress_pct ?? 0}%`}</span>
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
          {onOpen && <button type="button" className="dc-btn dc-btn-primary" onClick={() => onOpen(item)}>更新进展</button>}
          <button type="button" className="dc-btn" onClick={() => onDetail && onDetail(item)}>查看详情</button>
        </div>

        {/* 事实格：主角卡原来只用左半边，右半边是空白；这几条本来就在数据里 */}
        <dl className="dc-facts">
          <dt>负责人</dt><dd className="dc-facts-text">{item.owner_name || '未指派'}</dd>
          <dt>部门</dt><dd className="dc-facts-text">{item.Department?.name || item.dept_name || '—'}</dd>
          <dt>{isContinuous(item) ? '动作截止日' : '到期日'}</dt><dd>{item.due_date ? String(item.due_date).slice(0, 10) : '未设'}</dd>
          <dt>最近更新</dt><dd>{daysAgo(item.updated_at)}</dd>
          <dt>{isContinuous(item) ? '季度时间参考' : '时间进度'}</dt><dd>{Number.isFinite(Number(item.time_progress)) ? `${Math.round(Number(item.time_progress))}%` : '—'}</dd>
          <dt>季度</dt><dd>{item.quarter || '—'}{item.year ? ` · ${item.year}` : ''}</dd>
        </dl>
      </div>

      {peers.length > 0 && (
        <aside className="dc-peers">
          <div className="dc-peers-title">同级待解决 {peers.length} · 按严重度排序 · 点行{onOpen ? '更新进展' : '看详情'}</div>
          {peers.map((p) => (
            <button type="button" className="dc-queue" key={p.id}
              onClick={() => (onOpen ? onOpen(p) : onDetail && onDetail(p))}
              title={`${p.name} · ${p.owner_name || '未指派'}`}>
              <i style={{ background: (STATUS_COLORS[p.status] || {}).dot || 'var(--mute)' }} />
              <span className="dc-queue-n">{p.name}</span>
              <span className="dc-queue-r">
                {(p._reasons || []).map((r, i) => <span key={i} style={{ color: r.color }}>{r.text}</span>)}
              </span>
              <span className="dc-queue-d">{dueText(p.days_until_due)}</span>
              <span className="dc-queue-p">{isContinuous(p) ? operatingStatusOf(p) : `${p.progress_pct ?? 0}%`}</span>
              <span className="dc-queue-a">{onOpen ? '更新' : '详情'}</span>
            </button>
          ))}
        </aside>
      )}
    </div>
  );
}
