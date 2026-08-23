import React from 'react';
import { paceTokenName } from '../../theme/tokens';

/**
 * 指标明细表（设计方案 §4.5）
 * ------------------------------------------------------------------
 * 列：指标名称 / 归属 / 目标 / 实际 / 完成率（条 + 时间进度刻度）/ 较上周 / 节奏。
 * 单位提到列名里并 nowrap，数字本身不重复带单位（方案 §3）。
 * 汇总行加粗 + --sel 底，与明细行区分。
 */
const fmt = (v) => (v == null ? '—' : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 }));

const paceOf = (rate, tp) => {
  if (rate == null || tp == null) return { text: '—', tone: 'faint' };
  const gap = rate - tp;
  const tone = paceTokenName(rate, tp);
  if (tone === 'up') return { text: `快 ${Math.max(0, gap).toFixed(0)}%`, tone: 'up' };
  if (tone === 'upSoft') return { text: '同步', tone: 'upSoftText' };
  return { text: `慢 ${Math.abs(gap).toFixed(0)}%`, tone: 'down' };
};

export default function KpiTable({ rows = [], summary, timeProgress, unit = '万', onRow }) {
  if (!rows.length) return null;

  const line = (r, isSum) => {
    const rate = r.target > 0 ? (r.actual / r.target) * 100 : null;
    const pace = paceOf(rate, timeProgress);
    const tone = rate == null ? 'mute' : paceTokenName(rate, timeProgress);
    const activate = () => { if (!isSum && onRow) onRow(r); };
    return (
      <div className={isSum ? 'kt-row kt-row-sum' : 'kt-row'} key={r.key || r.name}
        onClick={activate}
        onKeyDown={(event) => {
          if (isSum || !onRow) return;
          if (event.key === 'Enter') activate();
          if (event.key === ' ') event.preventDefault();
        }}
        onKeyUp={(event) => { if (event.key === ' ') activate(); }}
        role={isSum ? undefined : 'button'} tabIndex={isSum ? undefined : 0}
        style={{ cursor: isSum ? 'default' : 'pointer' }}>
        <span className="kt-name" title={r.name}>{r.name}{r.unit && !isSum ? <em className="kt-unit">{r.unit}</em> : null}</span>
        <span className="kt-dept">{r.dept || '—'}</span>
        <span className="kt-num">{fmt(r.target)}</span>
        <span className="kt-num">{fmt(r.actual)}</span>
        <span className="kt-rate">
          <span className="kt-rate-track">
            <i style={{ width: `${Math.max(0, Math.min(100, rate || 0))}%`, background: `var(--${tone})` }} />
            {timeProgress != null && (
              <b style={{ left: `${Math.max(0, Math.min(100, timeProgress))}%` }}
                title={`时间进度 ${timeProgress.toFixed(0)}%`} />
            )}
          </span>
          <span>{rate == null ? '—' : `${rate.toFixed(0)}%`}</span>
        </span>
        <span className="kt-num" style={{ color: r.wow == null ? 'var(--faint)' : r.wow > 0 ? 'var(--up)' : r.wow < 0 ? 'var(--down)' : 'var(--dim)' }}>
          {r.wow == null ? '—' : `${r.wow > 0 ? '+' : ''}${fmt(r.wow)}`}
        </span>
        <span className="kt-pace" style={{ color: `var(--${pace.tone})` }}>{pace.text}</span>
      </div>
    );
  };

  return (
    <div className="kt">
      <div className="kt-head">
        <span>指标名称</span>
        <span>归属</span>
        <span className="kt-num">目标</span>
        <span className="kt-num">实际</span>
        <span>完成率</span>
        <span className="kt-num">较上周</span>
        <span className="kt-pace">节奏</span>
      </div>
      {rows.map((r) => line(r, false))}
      {summary && line({ ...summary, name: summary.name || '合计', dept: '' }, true)}
      <div className="kt-note">
        完成率条上的竖线是当前时间进度（{timeProgress == null ? '—' : `${timeProgress.toFixed(0)}%`}）·
        「节奏」= 完成率与时间进度的差，如「快 17%」= 完成率高出时间进度 17 个百分点 · 「较上周」取自指标历史回放，非周报快照
      </div>
    </div>
  );
}
