import SurfaceModal from './SurfaceModal';
import React, { useState, useMemo, useEffect } from 'react';
import { isContinuous, goalPctOf, projectMetricText, operatingStatusOf } from '../../utils/projectManagement';
import { STATUS_COLORS } from '../../utils/constants';

/**
 * 全部项目弹层（设计方案 §4.4）
 * ------------------------------------------------------------------
 * 左表可滚动、点行即在右侧 292px 预览；右侧给进度环 + 三项要点 + 下一步 + 最近更新，
 * 并提供「在页面中打开完整详情」与「直接今日更新」两个出口。
 * 底部统计条写明数据来源——这张表是全量，容易被误当成筛选后的结果。
 */
const dueText = (d) => (d == null ? '未设到期' : d < 0 ? `逾期 ${-d} 天` : d === 0 ? '今天到期' : `${d} 天后`);

function Ring({ pct = 0, tone = 'graphite', size = 92 }) {
  const R = 40;
  const C = 2 * Math.PI * R;
  const on = Math.max(0, Math.min(100, pct)) / 100 * C;
  return (
    <svg viewBox="0 0 100 100" style={{ width: size, height: size, display: 'block' }}
      role="img" aria-label={`进度 ${pct}%`}>
      <circle cx="50" cy="50" r={R} fill="none" stroke="var(--sunk)" strokeWidth="9" />
      <circle cx="50" cy="50" r={R} fill="none" stroke={`var(--${tone})`} strokeWidth="9"
        strokeDasharray={`${on.toFixed(2)} ${C.toFixed(2)}`}
        transform="rotate(-90 50 50)" strokeLinecap="butt" />
      <text x="50" y="55" textAnchor="middle"
        style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-2)', fill: 'var(--ink)' }}>{pct ?? 0}</text>
      <text x="50" y="68" textAnchor="middle" style={{ fontSize: 'var(--fs-6)', fill: 'var(--faint)' }}>%</text>
    </svg>
  );
}

export default function AllProjectsModal({
  open, onClose, items = [], logsOf, onOpenDetail, onToday,
}) {
  const [sel, setSel] = useState(null);
  const [logs, setLogs] = useState([]);

  useEffect(() => {
    if (open && items.length && !sel) setSel(items[0]);
    if (!open) { setSel(null); setLogs([]); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, items]);

  useEffect(() => {
    let alive = true;
    if (!sel || !logsOf) { setLogs([]); return undefined; }
    logsOf(sel.id).then((r) => { if (alive) setLogs(r || []); }).catch(() => { if (alive) setLogs([]); });
    return () => { alive = false; };
  }, [sel, logsOf]);

  const stats = useMemo(() => {
    const by = (f) => items.filter(f).length;
    return {
      total: items.length,
      risk: by((p) => p.status === '风险'),
      due: by((p) => p.status !== '完成' && p.days_until_due != null && p.days_until_due <= 7),
      done: by((p) => p.status === '完成'),
      noOwner: by((p) => !p.owner_name),
    };
  }, [items]);

  const st = sel ? (STATUS_COLORS[sel.status] || {}) : {};
  const tone = sel?.status === '风险' ? 'down' : sel?.status === '完成' ? 'up' : 'graphite';

  return (
    <SurfaceModal open={open} onCancel={onClose} footer={null} width={1000} title="全部项目" destroyOnHidden>
      <div className="ap">
        <div className="ap-table">
          <div className="ap-head">
            <span>#</span><span>名称</span><span>归属</span><span>状态</span><span>进度</span><span>到期</span>
          </div>
          <div className="ap-scroll">
            {items.map((p, i) => (
              <div key={p.id}
                className={sel?.id === p.id ? 'ap-row ap-row-on' : 'ap-row'}
                onClick={() => setSel(p)} role="button" tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(p); } }}>
                <span className="ap-idx">{i + 1}</span>
                <span className="ap-name" title={p.name}>{p.name}</span>
                <span className="ap-dept">{p.Department?.name || '—'}</span>
                <span className="ap-status">
                  <i style={{ background: (STATUS_COLORS[p.status] || {}).dot || 'var(--mute)' }} />{operatingStatusOf(p)}
                </span>
                <span className="ap-prog">
                  <span className="ap-prog-track">
                    <i style={{ width: `${Math.max(0, Math.min(100, goalPctOf(p) || 0))}%`,
                      background: (STATUS_COLORS[p.status] || {}).dot || 'var(--mute)' }} />
                  </span>
                  <b>{goalPctOf(p) == null ? '待评估' : `${Math.round(goalPctOf(p))}%`}</b>
                </span>
                <span className="ap-due">{isContinuous(p) ? p.action_due_date || '未设动作日期' : dueText(p.days_until_due)}</span>
              </div>
            ))}
          </div>
        </div>

        <aside className="ap-side">
          {!sel ? <div className="ap-none">选择左侧任一项目查看预览</div> : (
            <>
              <div className="ap-side-head">
                <span className="ap-side-tag"><i style={{ background: st.dot || 'var(--mute)' }} />{operatingStatusOf(sel)}</span>
                <span className="ap-side-name">{sel.name}</span>
              </div>

              <div className="ap-ring">{isContinuous(sel) ? <div className="op-goal-cell"><b>{projectMetricText(sel)}</b><small>{sel.cycle_goal?.metric_name || '待明确周期目标'}</small><small>{sel.operating_status_reason}</small></div> : <Ring pct={sel.progress_pct ?? 0} tone={tone} />}</div>

              <div className="ap-facts">
                <div><span>负责人</span><b>{sel.owner_name || '未指派'}</b></div>
                <div><span>归属</span><b>{sel.Department?.name || '—'}</b></div>
                <div><span>到期</span><b>{sel.due_date || '未设置'}</b></div>
              </div>

              <div className="ap-next">
                <div className="ap-next-k">下一步</div>
                <div className="ap-next-v">{sel.next_step || sel.next_action || '未填写'}</div>
              </div>

              <div className="ap-logs">
                <div className="ap-next-k">最近更新</div>
                {logs.length === 0 ? <div className="ap-logs-none">暂无更新记录</div>
                  : logs.slice(0, 3).map((l) => (
                    <div className="ap-log" key={l.id}>
                      <span>{String(l.created_at || '').slice(5, 10)}</span>
                      <p>{l.progress_content || l.weekly_progress || l.content || '—'}</p>
                    </div>
                  ))}
              </div>

              <div className="ap-actions">
                <button type="button" className="ap-btn ap-btn-primary"
                  onClick={() => { onOpenDetail && onOpenDetail(sel); onClose(); }}>
                  在页面中打开完整详情
                </button>
                {onToday && (
                  <button type="button" className="ap-btn"
                    onClick={() => { onToday(sel); onClose(); }}>直接今日更新</button>
                )}
              </div>
            </>
          )}
        </aside>
      </div>

      <div className="ap-foot">
        <span>共 <b>{stats.total}</b> 个</span>
        <span>风险 <b>{stats.risk}</b></span>
        <span>7 日内到期 <b>{stats.due}</b></span>
        <span>已完成 <b>{stats.done}</b></span>
        <span>未指派负责人 <b>{stats.noOwner}</b></span>
        <span className="ap-foot-src">数据来源：projects 表 · 当前季度全量，不受上方视角筛选影响</span>
      </div>
    </SurfaceModal>
  );
}
