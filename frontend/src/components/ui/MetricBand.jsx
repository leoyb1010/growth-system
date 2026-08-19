import React from 'react';
import Sparkline2 from './Sparkline2';

/**
 * 指标带（设计方案 §4.1-2）
 * ------------------------------------------------------------------
 * 六格一行，发丝线分格，不用卡片。每格自上而下：
 *   标签 + 环比 → 大数字 + 单位 → 整宽走势线（独立一行，不与数字抢空间）→ 完成率细条
 * 走势线独立成行是方案 §5-2 的要求：数字与图形同排时窄屏下图形会把数字挤到换行。
 *
 * 每格 item：
 *   { key, label, value, unit, delta, deltaUnit, series, rate, timeProgress, tone, hint, partial }
 *   value 为 null 时该格显示「—」，不编造数值。
 */
const fmtNum = (v) => (v == null ? '—'
  : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 1 }));

function Delta({ value, unit }) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const v = Number(value);
  if (v === 0) return <span className="mb-delta mb-delta-flat">持平</span>;
  const up = v > 0;
  return (
    <span className={up ? 'mb-delta mb-delta-up' : 'mb-delta mb-delta-down'}>
      {up ? '↑' : '↓'}{fmtNum(Math.abs(v))}{unit || ''}
    </span>
  );
}

export default function MetricBand({ items = [], dense = false }) {
  const shown = items.filter(Boolean);
  if (!shown.length) return null;

  return (
    <div className={dense ? 'metric-band metric-band-dense' : 'metric-band'} role="group" aria-label="核心指标">
      {shown.map((it) => {
        const tone = it.tone || 'graphite';
        const pct = it.rate == null ? null : Math.max(0, Math.min(100, Number(it.rate)));
        return (
          <div className="mb-cell" key={it.key}>
            <div className="mb-head">
              <span className="mb-label">{it.label}</span>
              <Delta value={it.delta} unit={it.deltaUnit} />
            </div>

            <div className="mb-value-row">
              {it.valuePrefix ? <span className="mb-prefix" style={{ color: `var(--${tone})` }}>{it.valuePrefix}</span> : null}
              {/* 方案 A：数值本身用墨色，语义色只给增量与进度条——一屏全是红数字时红就不是信号了 */}
              <span className="mb-value">{fmtNum(it.value)}</span>
              {it.unit ? <span className="mb-unit">{it.unit}</span> : null}
              {it.partial ? <span className="mb-partial">至今</span> : null}
            </div>

            {/* 走势线独立整宽一行。没有序列的指标留白而不画基线——画一条平线会被读成
                「走势持平」，那是编造；有 compare 的格子在这一行画两根对比条。 */}
            <div className="mb-spark">
              {Array.isArray(it.compare) && it.compare.length ? (
                <div className="mb-cmp">
                  {it.compare.map((c) => (
                    <div className="mb-cmp-row" key={c.label}>
                      <span className="mb-cmp-l">{c.label}</span>
                      <span className="mb-cmp-track"><i style={{ width: `${Math.max(0, Math.min(100, c.pct || 0))}%`, background: `var(--${c.tone})` }} /></span>
                      <b className="mb-cmp-v">{Number(c.pct || 0).toFixed(0)}%</b>
                    </div>
                  ))}
                </div>
              ) : Array.isArray(it.series) && it.series.length >= 2
                ? <Sparkline2 data={it.series} tone={tone} height={30} hollowLast={!!it.partial} />
                : <div className="mb-spark-empty" />}
            </div>

            {pct != null && (
              <div className="mb-rate">
                <div className="mb-rate-track">
                  <i style={{ width: `${pct}%`, background: `var(--${tone})` }} />
                  {/* 时间进度刻度：判断"快了还是慢了"的唯一参照，必须与条同用百分比定位 */}
                  {it.timeProgress != null && (
                    <b style={{ left: `${Math.max(0, Math.min(100, Number(it.timeProgress)))}%` }}
                      title={`时间进度 ${Number(it.timeProgress).toFixed(0)}%`} />
                  )}
                </div>
                <span className="mb-rate-txt">{Number(it.rate).toFixed(0)}%</span>
              </div>
            )}

            {it.hint ? <div className="mb-hint">{it.hint}</div> : null}
          </div>
        );
      })}
    </div>
  );
}
