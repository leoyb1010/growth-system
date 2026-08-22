import React from 'react';
import { paceTokenName } from '../../theme/tokens';

/**
 * 四季度卡（设计方案 §4.5 顶部）
 * ------------------------------------------------------------------
 * 每季一格：完成率大数字 + 与时间进度的差值 + 进度条（当前季带时间进度竖线）
 * + 实际 / 目标。差值直接写「领先 X% / 落后 X%」，不用「个点」这类术语。
 */
const fmt = (v) => (v == null ? '—' : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 }));

// 好坏判定一律走 theme/tokens 的 paceTokenName —— 这里原本自己复刻了一份，
// 而且把「基本同步」判成 downSoft(风险绿)，于是同一张卡上「领先 2.4%」是达成红、
// 紧挨着的完成率大数字却是风险绿，同一件事给出两个相反的信号。
// 口径只能有一个出处，任何页面都不许再复刻。

// 图形色 → 文字安全色的映射（只作用于数字与文案，不影响轨道与填充）
const TEXT_TONE = { mute: 'faint', upSoft: 'upSoftText', downSoft: 'downSoftText' };

export default function QuarterCards({ items = [], unit = '万元' }) {
  if (!items.length) return null;
  return (
    <div className="qc">
      {items.map((q) => {
        const rate = q.target > 0 ? (q.actual / q.target) * 100 : null;
        // 未开始的季度不着落后色：0% 是"还没到"，不是"没做到"
        const notStarted = !q.is_current && (q.actual || 0) === 0 && q.target > 0;
        const tone = notStarted ? 'mute' : paceTokenName(rate, q.is_current ? q.time_progress : null);
        const gap = rate != null && q.time_progress != null ? rate - q.time_progress : null;
        return (
          <div className={q.is_current ? 'qc-cell qc-cell-cur' : 'qc-cell'} key={q.quarter}>
            <div className="qc-head">
              <span className={q.is_current ? 'qc-q qc-q-cur' : 'qc-q'}>{q.quarter}</span>
              {q.is_current && <span className="qc-cur-tag">本季</span>}
            </div>
            <div className="qc-rate">
              {/* 数字要用文字安全的色档：mute 是轨道/禁用的图形色，30px 的「0」着上去
                  只有 1.7:1、等于把一个数据点抹掉；upSoft/downSoft 同理只有 2.7–2.9:1。
                  轨道那边继续用原图形色，两者分开。 */}
              <b style={{ color: `var(--${TEXT_TONE[tone] || tone})` }}>{rate == null ? '—' : rate.toFixed(0)}</b>
              <span>%</span>
              {notStarted && <em style={{ color: 'var(--faint)' }}>未开始</em>}
              {gap != null && q.is_current && (
                <em style={{ color: gap >= 0 ? 'var(--up)' : 'var(--down)' }}>
                  {gap >= 0 ? '领先 ' : '落后 '}{Math.abs(gap).toFixed(1)}%
                </em>
              )}
            </div>
            <div className="qc-track">
              <i style={{ width: `${Math.max(0, Math.min(100, rate || 0))}%`, background: `var(--${tone})` }} />
              {q.is_current && q.time_progress != null && (
                <b style={{ left: `${Math.max(0, Math.min(100, q.time_progress))}%` }}
                  title={`时间进度 ${q.time_progress.toFixed(0)}%`} />
              )}
            </div>
            <div className="qc-nums">
              实际 <b>{fmt(q.actual)}</b> / 目标 <b>{fmt(q.target)}</b> {unit}
            </div>
          </div>
        );
      })}
    </div>
  );
}
