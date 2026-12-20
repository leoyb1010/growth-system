import React from 'react';
import Sparkline2 from './Sparkline2';
import { fmtNum } from '../../utils/format';
import AskButton from '../ai/AskButton';

/**
 * 重点业务指标带（驾驶舱环廊式升级 · 2026-09-05）
 * ------------------------------------------------------------------
 * 设计稿：单行 N 格，格间发丝线，末格无。格内自上而下：
 *   标签 + 环比（mono）→ 22px 数字 + 单位 → 20px 迷你描线走势 → 3px 完成率条（growX）→ 目标口径
 * 格数随数据（当前 CPS / 学习会员 / 拓展组 / 运营组 = 4）auto-fit 铺满一行，不留空轨。
 * item 结构与 MetricBand 相同：{ key, label, value, unit, series, rate, timeProgress, tone, hint, partial }
 * value 为 null 时显示「—」，不编造数值；没有序列不画基线（画平线会被读成"持平"）。
 * MetricBand 仍被 CPS / ASO 看板使用，这里是驾驶舱专用的另一套解剖，不动它。
 */

function Delta({ series }) {
  // 缺失点（null / ''）不按 0 参与相减：任一端缺失就不给百分比（审计 R4 P1-12）
  const toNum = (v) => (v == null || v === '' ? NaN : Number(v));
  if (!Array.isArray(series) || series.length < 2) return null;
  const prev = toNum(series[series.length - 2]), last = toNum(series[series.length - 1]);
  if (!Number.isFinite(prev) || !Number.isFinite(last) || prev === 0) return null;
  const pct = ((last - prev) / Math.abs(prev)) * 100;
  const dir = Math.sign(Math.round(pct * 10));
  if (dir === 0) return <span className="ck-delta ck-delta-flat">持平</span>;
  return (
    <span className={dir > 0 ? 'ck-delta ck-delta-up' : 'ck-delta ck-delta-down'} title="较上周">
      {dir > 0 ? '↑' : '↓'}{Math.abs(pct).toFixed(1)}%
    </span>
  );
}

const clamp = (v) => Math.max(0, Math.min(100, Number(v) || 0));

export default function CockpitBand({ items = [], hideDelta = false, askScope = '' }) {
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  return (
    <div className="ck-band" role="group" aria-label="重点业务指标">
      {shown.map((it) => {
        const tone = it.tone && it.tone !== 'mute' ? it.tone : 'graphite';
        const hasRate = it.rate != null;
        const hasSeries = Array.isArray(it.series) && it.series.length >= 2;
        return (
          <div className="ck-cell" key={it.key}>
            <div className="ck-cell-head">
              <span>{it.label}</span>
              <span className="ck-cell-tools">
              {!hideDelta && <Delta series={it.series} />}
              <AskButton className="ask-btn-cell" context={[
                `${askScope ? `${askScope} ` : ''}${it.label}`,
                it.value != null && Number.isFinite(Number(it.value)) ? `${fmtNum(it.value)}${it.unit || ''}` : null,
                hasRate ? `完成率 ${Number(it.rate).toFixed(1)}%` : null,
              ].filter(Boolean).join('，')} />
              </span>
            </div>
            <div className="ck-cell-val">
              <b>{fmtNum(it.value)}</b>
              {it.unit ? <span>{it.unit}</span> : null}
              {it.partial ? <span>至今</span> : null}
            </div>
            <div className="ck-cell-spark">
              {hasSeries
                ? <Sparkline2 data={it.series} tone={tone} height={20} area={false} showDot={false} draw strokeWidth={1.5} />
                : <div style={{ height: 20 }} />}
            </div>
            {hasRate && (
              <div className="ck-cell-rate" title={`完成率 ${Number(it.rate).toFixed(0)}%${it.timeProgress != null ? ` · 时间进度 ${Number(it.timeProgress).toFixed(0)}%` : ''}`}>
                <i style={{ width: `${clamp(it.rate)}%`, background: `var(--${tone})` }} />
                {it.timeProgress != null && <b style={{ left: `${clamp(it.timeProgress)}%` }} />}
              </div>
            )}
            <div className="ck-cell-hint">
              {hasRate ? `完成率 ${Number(it.rate).toFixed(0)}% · ` : ''}{it.hint || ''}
            </div>
          </div>
        );
      })}
    </div>
  );
}
