import React from 'react';
import { useNavigate } from 'react-router-dom';
import Sparkline2 from './Sparkline2';
import CountUp from './CountUp';
import SettleBand from './SettleBand';
import { paceTokenName } from '../../theme/tokens';

/**
 * 主控台首屏主角带（视觉升级一期 · 8/4 版式）
 * ------------------------------------------------------------------
 * 以前是六格同尺寸 KPI 并排：GMV、利润、节奏差、风险、到期、超期各占 1/6，
 * 28px 的数字挤在 11.5px 标签堆里，读的人要自己找重点。
 *
 * 2026-08-19 用户指出 GMV 与利润同权，不该 8/4。现在：
 *   · GMV | 利润 双主角 6/6，两张卡完全同一套解剖（大数字、完成率 vs 时间进度双条、走势线），都是 L2；
 *   · 「今天要盯的三件事」压成双主角正下方的一条横带（风险 / 到期 / 超期，各带出口）。
 * 节奏差（领先/落后 X%）并进各自的双条。同屏 L2 只有这两张。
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

/** 这个指标在当前视角下有没有内容：目标与实际都为 0/空 就是"本视角没有这个指标"。
 *  部门用户只有 GMV、没有利润指标，此前会渲染成「0 万元 / 目标 0 / 落后时间进度 54.3%」
 *  的主角卡 —— 一半首屏是假告警，还画了一条 0 的平线。 */
const hasContent = (m) => !!m && (Number(m.value) > 0 || Number(m.rate) > 0
  || /[1-9]/.test(String(m.hint || '')) || (Array.isArray(m.series) && m.series.some((v) => Number(v) > 0)));

export default function HeroBand({ gmv, profit, timeProgress, watch = [] }) {
  const navigate = useNavigate();
  const cards = [gmv, profit].filter(hasContent);
  if (!cards.length) return null;

  const HeroCard = ({ m }) => {
    if (!m) return <div className="hero-main hero-empty l1">暂无数据</div>;
    const gap = m.rate == null || timeProgress == null ? null : Number(m.rate) - Number(timeProgress);
    const gapTone = gap == null ? 'graphite' : paceTokenName(m.rate, timeProgress);
    const gapTextTone = gapTone === 'upSoft' ? 'upSoftText' : gapTone;
    const gapText = gap == null ? '' : `${gap >= 0 ? '领先' : '落后'}时间进度 ${Math.abs(gap).toFixed(1)}%`;
    const barTone = gapTone === 'graphite' ? 'up' : gapTone;
    return (
      <section className="hero-main l2">
        <div className="hero-head">
          <span className="hero-label">{m.label}</span>
          <Delta value={m.delta} unit={m.deltaUnit} />
          {m.partial ? <span className="mb-partial">至今</span> : null}
        </div>
        <div className="hero-value-row">
          <CountUp className="hero-value" value={m.value} format={fmtNum} />
          <span className="hero-unit">{m.unit || '万元'}</span>
          {gap != null && <span className="hero-gap" style={{ color: `var(--${gapTextTone})` }}>{gapText}</span>}
        </div>
        <div className="hero-cmp">
          <div className="mb-cmp-row"><span className="mb-cmp-l">完成率</span>
            <span className="mb-cmp-track"><i style={{ width: `${Math.max(0, Math.min(100, Number(m.rate) || 0))}%`, background: `var(--${barTone})` }} /></span>
            <b className="mb-cmp-v">{Number(m.rate || 0).toFixed(0)}%</b></div>
          <div className="mb-cmp-row"><span className="mb-cmp-l">时间进度</span>
            <span className="mb-cmp-track"><i style={{ width: `${Math.max(0, Math.min(100, Number(timeProgress) || 0))}%`, background: 'var(--mute)' }} /></span>
            <b className="mb-cmp-v">{Number(timeProgress || 0).toFixed(0)}%</b></div>
        </div>
        <div className="hero-spark">
          {Array.isArray(m.series) && m.series.length >= 2
            ? <Sparkline2 data={m.series} tone={barTone} height={52} hollowLast={!!m.partial} showValue format={fmtNum} />
            : <div className="mb-spark-empty" />}
        </div>
        {/* 预测收敛带(签名):有分位预测才画,没有就完全不占位 —— 不留空轨假装有预测 */}
        {m.forecast && m.forecast.p50 != null && (
          <div className="hero-settle">
            <SettleBand
              lo={m.forecast.lo} p50={m.forecast.p50} hi={m.forecast.hi}
              target={m.forecast.target}
              labelP50={`预计收官 ${fmtNum(m.forecast.p50)}`}
              // 这条轴整条是**全年**口径（预计收官 / P25–P75 / 达成概率都是全年），
              // 而卡片下方 hint 里的「目标 2,216 万元」是**本季**目标。
              // 刻度只写「目标」两个字时，读者会把它对上唯一看得见的那个数字，
              // 于是把「预计收官 10,350」读成超目标 4.7 倍（真实全年口径是 6,966 → 1.49 倍）。
              // 同一张卡里并存两个周期的「目标」，必须各自写清是哪一个。
              labelTarget={m.forecast.target != null ? `全年目标 ${fmtNum(m.forecast.target)}` : '全年目标'}
            />
            <div className="hero-settle-foot">
              {m.forecast.prob != null && (
                <span>全年达成概率 <b style={{ color: `var(--${m.forecast.prob >= 70 ? 'up' : m.forecast.prob >= 40 ? 'upSoft' : 'down'})` }}>
                  {Math.round(m.forecast.prob)}%</b></span>
              )}
              {/* 区间数字不进正文（2026-08-29 用户拍板）：收敛带图形本身已画出区间，悬停可看数值 */}
              {m.forecast.lo != null && m.forecast.hi != null && (
                <span title={`预测区间 ${fmtNum(m.forecast.lo)} ~ ${fmtNum(m.forecast.hi)}`} style={{ cursor: 'help' }}>推算、非对账数字</span>
              )}
            </div>
          </div>
        )}
        <div className="hero-foot">
          <span>{m.hint}</span>
          <span className="hero-foot-r">近 {Array.isArray(m.series) ? m.series.length : 0} 周走势</span>
        </div>
      </section>
    );
  };

  return (
    <div className="hero-wrap" role="group" aria-label="首屏核心指标">
      {/* 只渲染"本视角确实有内容"的指标：部门用户通常只有 GMV，
          此时单卡整宽而不是留半屏 0 值。 */}
      <div className={cards.length > 1 ? 'hero hero-twin' : 'hero hero-solo'}>
        {cards.map((m) => <HeroCard key={m.key || m.label} m={m} />)}
      </div>
      <div className="hero-watch hero-watch-strip l1" role="list" aria-label="今天要盯的">
        <span className="hero-label">今天要盯的</span>
        {watch.map((w) => (
          <div key={w.key} role="listitem" className={`hero-watch-item ${w.count > 0 ? '' : 'hero-watch-ok'}`}
            tabIndex={w.to ? 0 : undefined}
            onClick={() => w.to && navigate(w.to)}
            onKeyDown={(e) => { if (w.to && e.key === 'Enter') navigate(w.to); }}>
            <i style={{ background: w.count > 0 ? `var(--${w.tone || 'down'})` : 'var(--mute)' }} />
            <b>{w.count}</b>
            <span>{w.label}</span>
            <em>{w.count > 0 ? (w.hint || '') : (w.okText || '无')}</em>
          </div>
        ))}
      </div>
    </div>
  );
}
