import React, { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { api } from '../../hooks/useAuth';
import useHealth from '../../hooks/useHealth';
import LedgerIcon from './LedgerIcon';
import { tableLabelOf } from '../../utils/constants';

/**
 * 盯盘栏（2026-09-23 v1.101.0，9/3 方案「≥1680 三栏」，用户同意本轮做）
 * ------------------------------------------------------------------
 * 宽屏（≥1680）右侧常驻一条 272px 的栏：不管在哪一页，「今天要盯的」都在视线里。
 *   · 今天要盯的：风险项目 / 今日到期 / 超 3 天未更新（与主控台同一口径，数据由外壳传入，不重复取）
 *   · 预测告警：未处理条数
 *   · 最近变更：今日审计留痕前 6 条，点击进重点工作定位
 *   · 数据同步：心跳（与顶栏共用同一个探针）
 * 主控台自带右栏，那一页不显示；⌥W 开关，状态记在本机。窄于 1680 时整条不渲染（CSS 同步隐藏）。
 */
function Stat({ label, n, tone, hint, onGo }) {
  const on = Number(n) > 0;
  return (
    <button type="button" className={on ? 'wr-stat' : 'wr-stat wr-stat-ok'} onClick={onGo}
      aria-label={`${label} ${n == null ? '未取到' : n}${on && hint ? `，${hint}` : ''}`}>
      <i style={{ background: on ? `var(--${tone})` : 'var(--mute)' }} />
      <span className="wr-stat-l">{label}</span>
      <b>{n == null ? '—' : n}</b>
    </button>
  );
}

export default function WatchRail({ counts = {}, onNavigate, onClose, refreshKey }) {
  const health = useHealth();
  const [changes, setChanges] = useState(null);
  const [changesErr, setChangesErr] = useState(false);

  useEffect(() => {
    let alive = true;
    api.get('/dashboard/today-changes')
      .then((res) => { if (!alive) return; if (res.code === 0) { setChanges(Array.isArray(res.data) ? res.data : []); setChangesErr(false); } })
      .catch(() => { if (alive) setChangesErr(true); });
    return () => { alive = false; };
  }, [refreshKey]);

  const recent = (changes || []).slice(0, 6);

  return (
    <aside className="watchrail" aria-label="盯盘栏">
      <div className="wr-head">
        <span className="wr-title">盯盘</span>
        <span className="wr-date">{dayjs().format('M月D日 ddd')}</span>
        <button type="button" className="wr-close" onClick={onClose} aria-label="收起盯盘栏（⌥W）" title="收起（⌥W）">
          <LedgerIcon name="close" />
        </button>
      </div>

      <section className="wr-sec">
        <div className="wr-sec-t">今天要盯的</div>
        <Stat label="风险项目" n={counts.risk} tone="down" hint="需要本周处置" onGo={() => onNavigate('/projects?lens=risk')} />
        <Stat label="今日到期" n={counts.due} tone="downSoft" hint="重点工作" onGo={() => onNavigate('/today')} />
        <Stat label="超 3 天未更新" n={counts.stale} tone="downSoft" hint="进度已断更" onGo={() => onNavigate('/today')} />
        <Stat label="预测告警" n={counts.alerts} tone="down" hint="全年缺口 / 概率变化" onGo={() => onNavigate('/forecast')} />
      </section>

      <section className="wr-sec">
        <div className="wr-sec-t">今日变更{changes ? <em>{changes.length} 条</em> : null}</div>
        {changesErr ? <div className="wr-none">变更没能加载，不代表今天没有变更</div>
          : changes == null ? <div className="wr-none">读取中…</div>
            : recent.length === 0 ? <div className="wr-none">今天还没有数据变更</div>
              : recent.map((c, i) => (
                <button type="button" className="wr-chg" key={`${c.table_name}-${c.record_id}-${i}`}
                  onClick={() => (c.table_name === 'projects' ? onNavigate(`/projects?focus=${c.record_id}`) : onNavigate('/week'))}>
                  <span className="wr-chg-t">{c.created_at ? dayjs(c.created_at).format('HH:mm') : ''}</span>
                  <span className="wr-chg-n">{c.record_name || tableLabelOf(c.table_name) || '变更'}</span>
                  <span className="wr-chg-k">{tableLabelOf(c.table_name)}{c.operator_name ? ` · ${c.operator_name}` : ''}</span>
                </button>
              ))}
        {changes && changes.length > recent.length && (
          <button type="button" className="link-btn wr-more" onClick={() => onNavigate('/week')}>在本周管理看全部 {changes.length} 条</button>
        )}
      </section>

      {/* 不设 role="status"：毫秒数每 30 秒变一次，读屏会跟着念；同步状态在顶栏心跳里已有无障碍说明 */}
      <section className="wr-sec wr-foot">
        <i className={health.ok ? 'wr-dot wr-dot-ok' : 'wr-dot'} />
        <span>{health.pending ? '同步探测中…' : health.text}{health.ms != null ? ` · ${health.ms}ms` : ''}</span>
      </section>
    </aside>
  );
}
