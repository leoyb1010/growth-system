import React from 'react';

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
  if (gap >= 5) return { text: `快 ${gap.toFixed(0)}%`, tone: 'up' };
  // 文字用 -Text 档：图形色 downSoft 在白底只有 2.7:1，读不清
  if (gap >= -5) return { text: '同步', tone: 'downSoftText' };
  return { text: `慢 ${(-gap).toFixed(0)}%`, tone: 'down' };
};

export default function KpiTable({ rows = [], summary, timeProgress, unit = '万', onRow }) {
  if (!rows.length) return null;

  const line = (r, isSum) => {
    const rate = r.target > 0 ? (r.actual / r.target) * 100 : null;
    const pace = paceOf(rate, timeProgress);
    const tone = rate == null ? 'mute'
      : timeProgress == null ? (rate >= 80 ? 'up' : rate >= 60 ? 'upSoft' : 'down')
        : (rate - timeProgress >= 5 ? 'up' : rate - timeProgress >= -5 ? 'downSoft' : 'down');
    return (
      <div className={isSum ? 'kt-row kt-row-sum' : 'kt-row'} key={r.key || r.name}
        onClick={() => !isSum && onRow && onRow(r)}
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
