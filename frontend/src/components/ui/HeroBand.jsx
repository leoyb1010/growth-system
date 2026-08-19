import React from 'react';
import { useNavigate } from 'react-router-dom';
import Sparkline2 from './Sparkline2';
import CountUp from './CountUp';

/**
 * 主控台首屏主角带（视觉升级一期 · 8/4 版式）
 * ------------------------------------------------------------------
 * 以前是六格同尺寸 KPI 并排：GMV、利润、节奏差、风险、到期、超期各占 1/6，
 * 28px 的数字挤在 11.5px 标签堆里，读的人要自己找重点。
 *
 * 现在：
 *   · 左 8：部门 GMV 主角卡（L2 抬升）—— 30px 数字、完成率 vs 时间进度双条、8 周走势
 *   · 右 4：利润小卡（L2）+ 「今天要盯的三件事」（L1）：风险 / 到期 / 超期，各带出口
 * 节奏差（领先/落后 X%）并进主角卡的双条，不再单独一格。
 * 同屏只有这两处 L2 抬升，其余全走 L1 色阶 —— 深度是稀缺资源。
 */
const fmtNum = (v) => (v == null ? '—'
  : Number(v).toLocaleString('zh-CN', { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 1 }));

function Delta({ value, unit }) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  const v = Number(value);
  if (v === 0) return <span className="mb-delta mb-delta-flat">持平</span>;
  const up = v > 0;
  return <span className={up ? 'mb-delta mb-delta-up' : 'mb-delta mb-delta-down'}>{up ? '↑' : '↓'}{fmtNum(Math.abs(v))}{unit || ''}</span>;
}

function RateBar({ rate, timeProgress, tone }) {
  if (rate == null) return null;
  const pct = Math.max(0, Math.min(100, Number(rate)));
  return (
    <div className="mb-rate">
      <div className="mb-rate-track">
        <i style={{ width: `${pct}%`, background: `var(--${tone})` }} />
        {timeProgress != null && (
          <b style={{ left: `${Math.max(0, Math.min(100, Number(timeProgress)))}%` }} title={`时间进度 ${Number(timeProgress).toFixed(0)}%`} />
        )}
      </div>
      <span className="mb-rate-txt">{pct.toFixed(0)}%</span>
    </div>
  );
}

export default function HeroBand({ gmv, profit, timeProgress, watch = [] }) {
  const navigate = useNavigate();
  if (!gmv) return null;
  const gap = gmv.rate == null || timeProgress == null ? null : Number(gmv.rate) - Number(timeProgress);
  const gapTone = gap == null ? 'graphite' : gap >= 0 ? 'up' : gap >= -5 ? 'downSoft' : 'down';
  const gapText = gap == null ? '' : `${gap >= 0 ? '领先' : '落后'}时间进度 ${Math.abs(gap).toFixed(1)}%`;

  return (
    <div className="hero" role="group" aria-label="首屏核心指标">
      {/* ── 左 8：主角 ── */}
      <section className="hero-main l2">
        <div className="hero-head">
          <span className="hero-label">{gmv.label}</span>
          <Delta value={gmv.delta} unit={gmv.deltaUnit} />
          {gmv.partial ? <span className="mb-partial">至今</span> : null}
        </div>
        <div className="hero-value-row">
          <CountUp className="hero-value" style={{ color: `var(--${gmv.tone || 'up'})` }} value={gmv.value} format={fmtNum} />
          <span className="hero-unit">{gmv.unit || '万元'}</span>
          {gap != null && <span className="hero-gap" style={{ color: `var(--${gapTone})` }}>{gapText}</span>}
        </div>
        <div className="hero-cmp">
          <div className="mb-cmp-row"><span className="mb-cmp-l">完成率</span>
            <span className="mb-cmp-track"><i style={{ width: `${Math.max(0, Math.min(100, Number(gmv.rate) || 0))}%`, background: `var(--${gapTone === 'graphite' ? 'up' : gapTone})` }} /></span>
            <b className="mb-cmp-v">{Number(gmv.rate || 0).toFixed(0)}%</b></div>
          <div className="mb-cmp-row"><span className="mb-cmp-l">时间进度</span>
            <span className="mb-cmp-track"><i style={{ width: `${Math.max(0, Math.min(100, Number(timeProgress) || 0))}%`, background: 'var(--graphite)' }} /></span>
            <b className="mb-cmp-v">{Number(timeProgress || 0).toFixed(0)}%</b></div>
        </div>
        <div className="hero-spark">
          {Array.isArray(gmv.series) && gmv.series.length >= 2
            ? <Sparkline2 data={gmv.series} tone={gmv.tone || 'up'} height={44} hollowLast={!!gmv.partial} />
            : <div className="mb-spark-empty" />}
        </div>
        <div className="hero-foot">
          <span>{gmv.hint}</span>
          <span className="hero-foot-r">近 {Array.isArray(gmv.series) ? gmv.series.length : 0} 周走势</span>
        </div>
      </section>

      {/* ── 右 4：利润 + 今天要盯的三件事 ── */}
      <div className="hero-side">
        {profit && (
          <section className="hero-sub l2">
            <div className="hero-head"><span className="hero-label">{profit.label}</span><Delta value={profit.delta} unit={profit.deltaUnit} /></div>
            <div className="hero-value-row">
              <CountUp className="hero-value hero-value-sm" style={{ color: `var(--${profit.tone || 'up'})` }} value={profit.value} format={fmtNum} />
              <span className="hero-unit">{profit.unit || '万元'}</span>
              {profit.partial ? <span className="mb-partial">至今</span> : null}
            </div>
            <RateBar rate={profit.rate} timeProgress={timeProgress} tone={profit.tone || 'up'} />
            <div className="hero-foot"><span>{profit.hint}</span></div>
          </section>
        )}
        <section className="hero-watch l1">
          <div className="hero-label">今天要盯的</div>
          <ul>
            {watch.map((w) => (
              <li key={w.key} className={w.count > 0 ? '' : 'hero-watch-ok'}
                role={w.to ? 'button' : undefined} tabIndex={w.to ? 0 : undefined}
                onClick={() => w.to && navigate(w.to)}
                onKeyDown={(e) => { if (w.to && e.key === 'Enter') navigate(w.to); }}>
                <i style={{ background: w.count > 0 ? `var(--${w.tone || 'down'})` : 'var(--mute)' }} />
                <b>{w.count}</b>
                <span>{w.label}</span>
                <em>{w.count > 0 ? (w.hint || '') : (w.okText || '无')}</em>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
