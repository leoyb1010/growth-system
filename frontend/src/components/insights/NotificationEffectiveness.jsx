import React, { useEffect, useState } from 'react';
import { Tooltip } from 'antd';
import { notificationApi } from '../../services/notificationApi';
import { num0 } from '../../utils/format';
import EmptyState from '../EmptyState';

/**
 * 提醒成效（2026-10 通知改造 §5.1，管理员）
 * ------------------------------------------------------------------
 * 每类站内通知近 30 天：送达 / 已读率 / 反馈分布 / 近 4 周已读率。
 * 连续 4 周已读率低于阈值的类型标「建议合并或停发」——只是建议，系统不会自动停发。
 * 语义色：低阅读率是风险，用风险色的文字档（--downSoftText），不用图形色当文字色。
 */
const pct = (v) => (v == null ? '—' : `${v}%`);
const COLS = { gridTemplateColumns: 'minmax(120px, 1fr) 56px 64px 140px 168px 104px', cursor: 'default' };

export default function NotificationEffectiveness({ days = 30 }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    notificationApi.effectiveness(days)
      .then((res) => { if (alive) { if (res && res.code === 0) setData(res.data); else setFailed(true); } })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [days]);

  const rows = (data && data.rows) || [];
  const threshold = (data && data.threshold_pct) || 15;
  const weeks = (data && data.weeks) || 4;

  return (
    <section aria-labelledby="noteff-title">
      <div className="section-title" id="noteff-title">
        提醒成效
        <span className="section-title-sub">
          {data ? `近 ${data.days} 天 · 连续 ${weeks} 周已读 <${threshold}% 列入建议，不自动停发` : ''}
        </span>
      </div>
      <div className="dl dl-noteff l2" role="table" aria-label="各类提醒成效">
        <div className="dl-head" role="row" style={COLS}>
          <span role="columnheader">类型</span>
          <span role="columnheader" style={{ textAlign: 'right' }}>送达</span>
          <span role="columnheader" style={{ textAlign: 'right' }}>已读率</span>
          <span role="columnheader" style={{ textAlign: 'right' }}>反馈<em className="dl-head-note">有用/误报/稍后</em></span>
          <span role="columnheader" style={{ textAlign: 'right' }}>近 {weeks} 周已读</span>
          <span role="columnheader" style={{ textAlign: 'right' }}>建议</span>
        </div>
        {failed ? <EmptyState compact boxed variant="error" title="提醒成效没能加载" reason="稍后刷新页面再看。" />
          : !data ? <EmptyState compact boxed title="正在加载提醒成效" />
            : rows.length === 0 ? <EmptyState compact boxed title={`近 ${data.days} 天没有站内提醒`} />
              : rows.map((r) => {
                const low = r.read_rate != null && r.read_rate < threshold;
                const fb = r.feedback || {};
                return (
                  <div className="dl-row dl-row-1" role="row" key={r.type} style={COLS} data-testid={`noteff-${r.type}`}>
                    <span className="dl-name" role="cell">{r.label}</span>
                    <Tooltip title={r.events > r.sent ? `合并前 ${r.events} 条` : ''}>
                      <span className="dl-pct" role="cell">{r.sent}</span>
                    </Tooltip>
                    <span className={low ? 'dl-pct dl-pct-warn' : 'dl-pct'} role="cell">{pct(r.read_rate)}</span>
                    <span className="dl-pct" role="cell">
                      {r.feedback_total ? `${num0(fb.useful)}/${num0(fb.false_alarm)}/${num0(fb.snooze)}` : '—'}
                    </span>
                    <Tooltip title={(r.weekly || []).map((w) => `${String(w.from).slice(5, 10)}起 ${w.read}/${w.sent}`).join('；')}>
                      <span className="dl-pct" role="cell" style={{ whiteSpace: 'nowrap' }}>{(r.weekly || []).map((w) => (w.read_rate == null ? '—' : w.read_rate)).join(' / ')}</span>
                    </Tooltip>
                    <span className={r.suggest ? 'dl-pct dl-pct-warn' : 'dl-pct'} role="cell">
                      {r.suggest ? '建议合并或停发' : '—'}
                    </span>
                  </div>
                );
              })}
      </div>
    </section>
  );
}
