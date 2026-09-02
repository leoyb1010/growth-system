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

/**
 * 方向感知取色（2026-09-02 r7 M-4）
 * ------------------------------------------------------------------
 * 后端已经把「客诉率」这类 lower_better 指标折算成有效完成率，并按它算出
 * progress_status；前端若继续拿**原始** completion_rate 过 paceTokenName，
 * 就会出现同一张卡上写着「✓ 超前于时间进度」、数字却染成落后绿的自相矛盾。
 *
 * 两套状态词表都要认：KPI 走 success/warning/error（getProgressColorKey），
 * 项目与周报部门汇总走 ahead/on_track/behind（getProgressStatus）。
 * 后端没给状态时（老周报快照、前端自己聚合出来的合计行）回退旧口径，
 * 不能因为缺一个字段就白屏或整列变灰。
 *
 * 放在这里而不是 theme/tokens.js：tokens 只负责「颜色是什么」，
 * 「这行数据算好还是坏」是业务判定，不该混进设计令牌。
 */
const STATUS_TOKEN = {
  ahead: 'up', success: 'up',
  on_track: 'upSoft', warning: 'upSoft',
  behind: 'down', error: 'down',
};

export function paceTokenOf(status, rate, timeProgress) {
  return STATUS_TOKEN[status] || paceTokenName(rate, timeProgress);
}

/** 令牌名 → 可直接当 color 用的 CSS 变量（upSoft 是图形色，文字必须换 upSoftText） */
export function paceColorOf(status, rate, timeProgress, text = false) {
  const tone = paceTokenOf(status, rate, timeProgress);
  return `var(--${text && tone === 'upSoft' ? 'upSoftText' : tone})`;
}

const paceOf = (rate, tp, status) => {
  if (rate == null || tp == null) return { text: '—', tone: 'faint' };
  const gap = rate - tp;
  const tone = paceTokenOf(status, rate, tp);
  // 只在「后端判快 / 原始差值为负」这类**方向相反**时才丢掉数字：
  // 反向指标（客诉率 2%/5%）原始差值 −27 个点，写「慢 27%」正好说反；
  // 而正向指标即使档位不同（后端 on_track vs 前端 up，两边容差带差 5 个点），
  // 差值本身仍是对的，照常显示，不白丢信息。
  const contradicts = status && ((tone === 'down') !== (gap < 0));
  if (contradicts) {
    if (tone === 'up') return { text: '超前', tone: 'up' };
    if (tone === 'upSoft') return { text: '同步', tone: 'upSoftText' };
    return { text: '落后', tone: 'down' };
  }
  if (tone === 'upSoft') return { text: '同步', tone: 'upSoftText' };
  if (gap >= 0) return { text: `快 ${gap.toFixed(0)}%`, tone };
  return { text: `慢 ${Math.abs(gap).toFixed(0)}%`, tone };
};

export default function KpiTable({ rows = [], summary, timeProgress, unit = '万', onRow }) {
  if (!rows.length) return null;

  const line = (r, isSum) => {
    const rate = r.target > 0 ? (r.actual / r.target) * 100 : null;
    // r.status = 后端 progress_status（由调用方从 KPI 行原样带下来）；合计行没有，走回退
    const pace = paceOf(rate, timeProgress, r.status);
    const tone = rate == null ? 'mute' : paceTokenOf(r.status, rate, timeProgress);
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
        「节奏」= 完成率与时间进度的差，如「快 17%」= 完成率高出时间进度 17 个百分点（客诉率这类反向指标按方向折算，只给超前 / 同步 / 落后档）· 「较上周」取自指标历史回放，非周报快照
      </div>
    </div>
  );
}
