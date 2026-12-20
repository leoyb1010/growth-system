import React from 'react';
import { useNavigate } from 'react-router-dom';
import Sparkline2 from './Sparkline2';
import CountUp from './CountUp';
import SettleBand from './SettleBand';
import RingGauge from './RingGauge';
import { paceTokenName } from '../../theme/tokens';
import { fmtNum } from '../../utils/format';
import AskButton from '../ai/AskButton';

/**
 * 主控台首屏「指标完成度带」（驾驶舱环廊式升级 · 2026-09-05）
 * ------------------------------------------------------------------
 * 版式按设计稿：`1fr 1fr 176px` —— GMV | 利润 双主角 + 「今天要盯的」三张竖排小卡。
 * 主角卡解剖（左列 → 右列）：
 *   标签 + 环比胶囊 → 40px mono 大数字（挂载时 1.2s 从 0 滚到位）→ 节奏差 + 目标 →
 *   完成率 / 时间进度 双细条（时间刻度 2px 墨线）→ 8 周描线走势 → 预测收敛带（有分位预测才画）
 *   ‖ 118px 完成率环形仪表（从 0 生长 1.4s，环上刻度指向时间进度）
 * 数据口径与 2026-08 的 HeroBand 一字不改：paceTokenName 是好坏判定的唯一出处，
 * 数值本身用 ink，语义色只给增量、条、环。
 *
 * 2026-08-19 用户指出 GMV 与利润同权；部门用户没有利润指标时只渲染有内容的卡（hasContent）。
 */

/** 环比胶囊：优先用周序列算百分比（设计稿 ↑6.4%），前值为 0 时退回绝对增量 */
function DeltaPill({ series, delta, unit }) {
  // 只看序列最后两点：缺失点（null / ''）不按 0 处理，任一端缺失就不给「较上周」百分比（审计 R4 P1-12）
  const toNum = (v) => (v == null || v === '' ? NaN : Number(v));
  const prev = Array.isArray(series) && series.length >= 2 ? toNum(series[series.length - 2]) : NaN;
  const last = Array.isArray(series) && series.length >= 2 ? toNum(series[series.length - 1]) : NaN;
  let text = null; let dir = 0; let title = '';
  if (Number.isFinite(prev) && Number.isFinite(last) && prev !== 0) {
    const pct = ((last - prev) / Math.abs(prev)) * 100;
    dir = Math.sign(Math.round(pct * 10));
    text = dir === 0 ? '持平' : `${dir > 0 ? '↑' : '↓'}${Math.abs(pct).toFixed(1)}%`;
    title = `较上周 ${dir >= 0 ? '+' : '−'}${fmtNum(Math.abs(last - prev))}${unit || ''}`;
  } else if (delta != null && Number.isFinite(Number(delta))) {
    const v = Number(delta);
    dir = Math.sign(v);
    text = dir === 0 ? '持平' : `${dir > 0 ? '↑' : '↓'}${fmtNum(Math.abs(v))}${unit || ''}`;
    title = '较上周';
  }
  if (text == null) return null;
  const cls = dir > 0 ? 'ck-pill ck-pill-up' : dir < 0 ? 'ck-pill ck-pill-down' : 'ck-pill ck-pill-flat';
  return <span className={cls} title={title}>{text}</span>;
}

/** 这个指标在当前视角下有没有内容：目标与实际都为 0/空 就是"本视角没有这个指标"。
 *  部门用户只有 GMV、没有利润指标，此前会渲染成「0 万元 / 目标 0 / 落后时间进度 54.3%」
 *  的主角卡 —— 一半首屏是假告警，还画了一条 0 的平线。 */
const hasContent = (m) => !!m && (Number(m.value) > 0 || Number(m.rate) > 0
  || /[1-9]/.test(String(m.hint || '')) || (Array.isArray(m.series) && m.series.some((v) => Number(v) > 0)));

const clamp = (v) => Math.max(0, Math.min(100, Number(v) || 0));

const METHOD_TEXT = { target: '目标节奏', pace: '流速', prior: '先验混合', manual: '手工', actual: '实际' };

/** 收敛带下方左侧那句：按预测状态说话（v10）—— 达成后保留预测、待录入/数据不足不给概率 */
function ForecastStateText({ f, scopeLabel }) {
  if (f.state === 'locked') return <span>{scopeLabel}目标已达成 · 预测继续更新</span>;
  if (f.state === 'pending_entry') return <span>{f.note || '本季还没有录入，暂按先验'}</span>;
  if (f.state === 'insufficient') return <span title={f.note || '本季观测不足两周'}>数据不足 · 暂不给概率</span>;
  if (f.prob == null) return <span />;
  return (
    <span>{scopeLabel}达成概率 <b style={{ color: `var(--${f.prob >= 70 ? 'up' : f.prob >= 40 ? 'upSoftText' : 'down'})` }}>
      {Math.round(f.prob)}%</b></span>
  );
}

/**
 * 主角卡。必须是模块级组件：定义在 HeroBand 渲染函数内部的话，每次父级重渲染都会换一个
 * 组件类型，React 会把卡整个卸了再装 —— 环廊每 4.5s 换一张卡都会让大数字从 0 重滚、
 * 进度条重长、仪表环重画（2026-09-05 截图里抓到的真回归）。
 */
/** 「问一下」带入的卡片上下文：口径 + 指标 + 数值 + 完成率 / 时间进度（缺失就不写，不编 0） */
function askContext(scope, m, tp) {
  const parts = [`${scope ? `${scope} ` : ''}${m.label}`];
  if (m.value != null && Number.isFinite(Number(m.value))) parts.push(`${fmtNum(m.value)}${m.unit || '万元'}`);
  if (m.rate != null && Number.isFinite(Number(m.rate))) parts.push(`完成率 ${Number(m.rate).toFixed(1)}%`);
  if (tp != null && Number.isFinite(tp)) parts.push(`时间进度 ${tp.toFixed(1)}%`);
  return parts.join('，');
}

function HeroCard({ m, tp, intro = false, memoryScope = '', askScope = '' }) {
  const gap = m.rate == null || tp == null ? null : Number(m.rate) - tp;
  const gapTone = gap == null ? 'graphite' : paceTokenName(m.rate, tp);
  // 文字必须走文字安全档（图形色 upSoft/downSoft 当文字对比度不够）
  const gapTextTone = gapTone === 'upSoft' ? 'upSoftText' : gapTone === 'downSoft' ? 'downSoftText' : gapTone;
  const barTone = gapTone === 'graphite' || gapTone === 'mute' ? 'up' : gapTone;
  const gapText = gap == null ? '' : `${gap >= 0 ? '领先' : '落后'}时间进度 ${Math.abs(gap).toFixed(1)}%`;
  const hasSeries = Array.isArray(m.series) && m.series.length >= 2;
  return (
    <section className="ck-hero" aria-label={m.label}>
      <div className="ck-hero-l">
        <div className="ck-hero-head">
          <span>{m.label}</span>
          {!m.hideDelta && <DeltaPill series={m.series} delta={m.delta} unit={m.deltaUnit} />}
          {m.partial ? <span className="mb-partial">至今</span> : null}
          <AskButton context={askContext(askScope, m, tp)} className="ask-btn-head" />
        </div>
        <div className="ck-hero-num">
          {/* 首次进入从 0 滚到位（入场编排）；之后按「上次看到的值 → 现在」滚，没变就直接显示 */}
          <CountUp className="ck-hero-val" value={m.value} format={fmtNum} fromZero={intro}
            memoryKey={`ck-hero:${memoryScope}:${m.key || m.label}`} />
          <span className="ck-hero-unit">{m.unit || '万元'}</span>
        </div>
        {/* 减负（2026-09-06）：有收敛带时目标写在收敛带的刻度上，这行只说节奏；没有收敛带才把目标带上 */}
        <div className="ck-hero-gap" style={gap != null ? { color: `var(--${gapTextTone})` } : undefined}>
          {[gapText, m.forecast ? null : m.hint].filter(Boolean).join(' · ')}
        </div>
        <div className="ck-bars">
          <span className="ck-bars-l">完成率</span>
          <span className="ck-track">
            <i style={{ width: `${clamp(m.rate)}%`, background: `var(--${barTone})` }} />
            {tp != null && <b style={{ left: `${clamp(tp)}%` }} title={`时间进度 ${tp.toFixed(0)}%`} />}
          </span>
          <span className="ck-bars-l">时间进度</span>
          <span className="ck-track ck-track-2">
            <i style={{ width: `${clamp(tp)}%`, background: 'var(--mute)' }} />
          </span>
        </div>
        <div className="ck-hero-spark">
          {hasSeries
            ? <Sparkline2 data={m.series} tone={barTone} height={40} hollowLast={!!m.partial} draw strokeWidth={1.8} />
            : <div className="ck-spark-empty" />}
        </div>
        {/* 预测收敛带（签名）：有分位预测才画，没有就完全不占位 —— 不留空轨假装有预测 */}
        {m.forecast && m.forecast.p50 != null && (() => {
          // 口径跟视图走：季度视图 = 本季收官 vs 本季目标；全年视图 = 全年收官 vs 全年目标（两个周期的「目标」必须各自写清）
          const yr = m.forecast.scope === 'year';
          const scopeLabel = yr ? '全年' : '本季';
          return (
            <div className="ck-hero-settle">
              <SettleBand
                lo={m.forecast.lo} p50={m.forecast.p50} hi={m.forecast.hi}
                target={m.forecast.target}
                labelP50={`${yr ? '预计收官' : '预计季末'} ${fmtNum(m.forecast.p50)}`}
                labelTarget={m.forecast.target != null ? `${scopeLabel}目标 ${fmtNum(m.forecast.target)}` : `${scopeLabel}目标`}
                height={40}
                memoryKey={`ck-settle:${memoryScope}:${m.key || m.label}`}
              />
              <div className="ck-hero-foot">
                <ForecastStateText f={m.forecast} scopeLabel={scopeLabel} />
                {m.forecast.lo != null && m.forecast.hi != null && (
                  <span title={`预测区间 P25–P75：${fmtNum(m.forecast.lo)} ~ ${fmtNum(m.forecast.hi)}${METHOD_TEXT[m.forecast.method] ? ` · 方法：${METHOD_TEXT[m.forecast.method]}` : ''}（推算、非对账）`} style={{ cursor: 'help' }}>
                    {m.forecast.intervalPct != null ? `区间 ±${Math.round(m.forecast.intervalPct)}%` : 'P25–P75 推算 · 非对账'}
                  </span>
                )}
              </div>
            </div>
          );
        })()}
        {/* 预测还在路上：先按收敛带 + 脚注的高度占位，弱网下不让下方整页跳一次（R1 弱网 CLS） */}
        {!m.forecast && m.forecastPending && <div className="ck-hero-settle ck-hero-settle-pending" aria-hidden="true" />}
        {!m.forecast && !m.forecastPending && hasSeries && (
          <div className="ck-hero-foot"><span /><span>近 {m.series.length} 周走势</span></div>
        )}
      </div>
      <div className="ck-hero-r">
        <RingGauge rate={m.rate} timeProgress={tp} tone={barTone} />
        <span>完成率 vs 时间进度</span>
      </div>
    </section>
  );
}

export default function HeroBand({ gmv, profit, timeProgress, watch = [], intro = false, memoryScope = '', askScope = '' }) {
  const navigate = useNavigate();
  const cards = [gmv, profit].filter(hasContent);
  if (!cards.length) return null;
  const tp = timeProgress == null ? null : Number(timeProgress);

  return (
    <div className={cards.length > 1 ? 'ck-top' : 'ck-top ck-top-solo'} role="group" aria-label="首屏核心指标">
      {cards.map((m) => <HeroCard key={m.key || m.label} m={m} tp={tp} intro={intro} memoryScope={memoryScope} askScope={askScope} />)}
      <div className="ck-watch" role="group" aria-label="今天要盯的">
        {watch.map((w) => {
          const on = Number(w.count) > 0;
          const pulse = on && (w.tone || 'down') === 'down';
          return (
            <button type="button" key={w.key}
              className={on ? 'ck-watch-item' : 'ck-watch-item ck-watch-ok'}
              onClick={() => w.to && navigate(w.to)}
              aria-label={`${w.label} ${w.count}${on ? `，${w.hint || ''}` : `，${w.okText || '无'}`}`}>
              <i className={pulse ? 'ck-watch-dot ck-watch-dot-pulse' : 'ck-watch-dot'}
                style={{ background: on ? `var(--${w.tone || 'down'})` : 'var(--mute)', color: on ? `var(--${w.tone || 'down'})` : undefined }} />
              <span className="ck-watch-txt">
                <span className="ck-watch-l">{w.label}</span>
                <span className="ck-watch-h">{on ? (w.hint || '') : (w.okText || '无')}</span>
              </span>
              <b className="ck-watch-n">{w.count}</b>
            </button>
          );
        })}
      </div>
    </div>
  );
}
