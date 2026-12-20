import ForecastPeriodBoundary from '../components/dashboard/ForecastPeriodBoundary';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, Row, Col, Segmented, Slider, Spin, Tag, Tooltip, Collapse } from 'antd';
import EmptyState from '../components/EmptyState';
import PageSkeleton from '../components/ui/PageSkeleton';
import { notifyFetchError } from '../utils/constants';
import FactorHelp from '../components/ui/FactorHelp';

import { api, useAuth } from '../hooks/useAuth';
import CountUp from '../components/ui/CountUp';
import AskButton from '../components/ai/AskButton';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import SettleBand from '../components/ui/SettleBand';
import ForecastAlertBanner from '../components/ForecastAlertPanel';
import { PathToTargetPanel, AiDiagnosisCard, ModelBadges } from '../components/ForecastInsightPanel';
// 本页不画 ECharts 图（柱图是 div 实现）：此前整套 echarts 注册在这里，打开预测页就多下载约 549KB（2026-09-23 删）
import { lazyPalette } from '../theme/chartColor';
import QuarterBars from '../components/ui/QuarterBars';
import BulletTable from '../components/ui/BulletTable';
import LedgerIcon from '../components/ui/LedgerIcon';
import { useTheme } from '../theme/ThemeProvider';
import { DARK, LIGHT, paceTokenName } from '../theme/tokens';
import { fmtInt, fmtYuan, fmtSignedPct } from '../utils/format';


// 图表在 canvas 上绘制，拿不到 CSS 变量：这里存令牌名，组件内用 useChartTokens 解析成具体色值。
const COLORS = lazyPalette({
  // 按语义取色（不是按原来的色相）：达成=红、风险=绿、临期=浅绿、中性=石墨
  primary: 'up',
  success: 'up',
  warning: 'upSoftText',
  error: 'down',
  cyan: 'graphite',
  purple: 'graphite',
  muted: 'faint',
  ink: 'ink',
});
const CONF = { high: '高置信', medium: '中置信', low: '低置信·参考' };
const SCENARIOS = [{ label: '保守', value: 'conservative' }, { label: '中性', value: 'neutral' }, { label: '乐观', value: 'optimistic' }];
const PRIMARY = ['GMV', '净利润'];

// KPI 值格式（值本身已是指标单位，如万元 / 万单）：fmtInt 取整千分位、带 unit 就紧跟单位。
// 不做「除以一万加个万」的压缩：值已经是万元了，再压一次会拼出「1.0 万万元」；
// 同一个数在主控台与全年收官对照表里都是 10,352。缺失显示「—」（原本地 fmt 把缺失写成 0，2026-10-17 统一到 utils/format）。
// CPS 联动块的值是「元」，走 fmtYuan：≥1 万写「X 万元」，否则「N 元」，不加「¥」。

const probColor = (p) => (p >= 70 ? 'var(--up)' : p >= 40 ? 'var(--upSoftText)' : 'var(--down)');

// v10：每张预测卡标出「这个数是怎么来的」与「现在处于什么状态」，文案短，解释收进悬停
const METHOD_TEXT = { target: '目标节奏', pace: '流速', prior: '先验混合', manual: '手工', actual: '实际' };
const METHOD_TIP = {
  target: '还没有上季实际可参照，剩余时间按本季目标节奏补齐',
  pace: '按本季实际流速外推，观测越久越信流速',
  prior: '按先验起算：上季实际 × 收缩后的历史环比，录入满两周后转按流速',
  manual: '叠加了手工设定的增速 / 情景 / 季节 / 事件',
  actual: '已结束，取录入实际',
};
const STATE_TEXT = { locked: '已达成', pending_entry: '待录入', insufficient: '数据不足' };
const STATE_TIP = {
  locked: '累计实际已达目标；预计收官与预测区间仍会随实际录入和情景调整更新',
  pending_entry: '本季还没有录入，暂按先验；录入后自动更新',
  insufficient: '本季观测不足两周，暂不给达成概率',
};

export function MethodTag({ method }) {
  if (!method || !METHOD_TEXT[method]) return null;
  return <Tooltip title={METHOD_TIP[method]}><span className="fc-method">{METHOD_TEXT[method]}</span></Tooltip>;
}

export function StateTag({ state }) {
  if (!STATE_TEXT[state]) return null;
  return (
    <Tooltip title={STATE_TIP[state]}>
      <span className={state === 'locked' ? 'fc-state fc-state-locked' : 'fc-state'}>{STATE_TEXT[state]}</span>
    </Tooltip>
  );
}

/** 卡底一行回测：「Q3 回测：误差 3.6%，区间覆盖 52%」，逐季与偏差收进悬停 */
export function BacktestLine({ bt }) {
  if (!bt || bt.mape_pct == null) return null;
  const tip = (
    <div>
      <div style={{ marginBottom: 4 }}>按当时的录入逐日重算本季预测，与最终实际对账</div>
      <div className="fc-tip-rows">
        <span>季度</span><span>误差</span><span>50%区间覆盖</span><span>80%</span>
        {(bt.quarters || []).map((q) => (
          <React.Fragment key={q.label}>
            <span>{String(q.label).slice(5)}</span><span>{q.mape_pct}%</span><span>{q.cover50_pct ?? '—'}%</span><span>{q.cover80_pct ?? '—'}%</span>
          </React.Fragment>
        ))}
      </div>
      {bt.bias_pct != null && <div style={{ marginTop: 4 }}>偏差 {bt.bias_pct > 0 ? '+' : ''}{bt.bias_pct}%（正 = 预测偏高）· {bt.samples} 个日样本</div>}
    </div>
  );
  return (
    <Tooltip title={tip}>
      <div className="fc-bt">
        {bt.quarter} 回测：误差 <b>{Number(bt.mape_pct).toFixed(1)}%</b>
        {bt.cover50_pct != null && <>，区间覆盖 <b>{Math.round(bt.cover50_pct)}%</b></>}
      </div>
    </Tooltip>
  );
}

const intervalText = (h, unit) => (h && h.p25 != null
  ? `50% 区间 ${fmtInt(h.p25, { unit })} ~ ${fmtInt(h.p75, { unit })}${h.p10 != null ? `；80% 区间 ${fmtInt(h.p10, { unit })} ~ ${fmtInt(h.p90, { unit })}` : ''}（推算、非对账数字）`
  : '');

/**
 * 本季卡（v10）：扇形条（中段 = 50% 区间、墨线 = P50、虚线 = 目标）+「区间 ±x%」+「达成概率」。
 * 待录入：数字给「—」并说明暂按先验；数据不足：给数不给概率；已锁定：本季已达成。
 */
export function QuarterHero({ ind }) {
  const h = (ind.horizons || []).find((x) => x.key === 'current_quarter') || {};
  const b = ind.basis || {};
  const state = h.state || b.quarter_state || 'normal';
  const cq = ind.achievement?.current_quarter;
  const note = ind.achievement?.current_quarter_state;
  const target = cq?.target ?? note?.target ?? (Number(b.current_target) > 0 ? b.current_target : null);
  const pending = state === 'pending_entry';
  return (
    <div className="fc-qcard">
      <div className="fc-qcard-h">
        <span className="fc-qcard-t">{ind.name} · 本季{b.current_quarter ? ` ${b.current_quarter}` : ''}</span>
        <MethodTag method={h.method || b.method} />
        <StateTag state={state} />
      </div>
      <div className="fc-qcard-row">
        <span className="fc-qcard-n">{pending ? '—' : fmtInt(h.p50)}{!pending && <i>{ind.unit}</i>}</span>
        {/* 目标在扇形条上用虚线标出；待录入没有条，目标写在这一行 */}
        <span className="fc-qcard-sub">实际 <b>{fmtInt(b.current_actual)}</b>{pending && target ? <> / 目标 <b>{fmtInt(target)}</b></> : null}</span>
      </div>
      {pending ? (
        <div className="fc-qcard-note">本季还没有录入，暂按先验{Number(h.p50) > 0 ? `（${fmtInt(h.p50, { unit: ind.unit })}）` : ''}</div>
      ) : (
        <>
          <SettleBand fan lo={h.p25} hi={h.p75} outerLo={h.p10} outerHi={h.p90} p50={h.p50} target={target}
            labelTarget={target ? `目标 ${fmtInt(target)}` : null}
            height={44} style={{ margin: '10px 0 0' }} memoryKey={`fc-q:${ind.name}`} />
          <div className="fc-qcard-foot">
            {h.interval_pct != null && (
              <Tooltip title={intervalText(h, ind.unit)}><span className="fc-qcard-help">区间 ±{Math.round(h.interval_pct)}%</span></Tooltip>
            )}
            {state === 'locked' ? <span>本季已达成</span>
              : cq?.prob_pct != null ? <span>达成概率 <b style={{ color: probColor(cq.prob_pct) }}>{Math.round(cq.prob_pct)}%</b></span>
                : state === 'insufficient' ? <Tooltip title={note?.reason || STATE_TIP.insufficient}><span className="fc-qcard-help">数据不足 · 暂不给概率</span></Tooltip>
                  : null}
          </div>
        </>
      )}
      <BacktestLine bt={ind.backtest} />
    </div>
  );
}

export function ConfBadge({ level }) {
  const { mode } = useTheme();
  // 高置信的墨色短线只表示置信等级，不使用达成/风险语义色。
  const label = CONF[level] || CONF.low;
  return (
    <span style={{
      fontSize: 'var(--fs-6)', fontWeight: 600, color: 'var(--dim)',
      background: 'var(--sunk)', border: '1px solid var(--line)', padding: '2px 8px',
    }}>
      {level === 'high' ? <span style={{
        color: 'var(--ink)', borderLeft: `2px solid ${(mode === 'dark' ? DARK : LIGHT).ink}`, paddingLeft: 6,
      }}>{label}</span> : label}
    </span>
  );
}

export function HorizonChip({ h, unit }) {
  const tip = h.is_partial ? '全年资料不完整，不能把已录入部分当作全年实际。请补齐各季度目标和实际。'
    : h.is_actual ? '全年已录入实际，非预测值；是否完成对账以业务核验为准。'
      : `P25–P75 模型区间 ${fmtInt(h.p25, { unit })} ~ ${fmtInt(h.p75, { unit })}${h.p10 != null ? `；P10–P90 ${fmtInt(h.p10, { unit })} ~ ${fmtInt(h.p90, { unit })}` : ''}${METHOD_TEXT[h.method] ? ` · 方法：${METHOD_TEXT[h.method]}` : ''}（推算、非对账数字）`;
  const pending = h.key === 'current_quarter' && h.state === 'pending_entry';
  return (
    // 区间默认不占版面（2026-08-29 用户拍板：正文只留主数字+置信，区间收进悬停）
    <Tooltip title={tip}>
      <div className="fc-chip" style={{ minWidth: 0, padding: '8px 10px', background: 'var(--sunk)', borderRadius: 0, cursor: 'help' }}>
        <div style={{ fontSize: 'var(--fs-6)', color: 'var(--dim)' }}>{h.label}</div>
        {/* key 变化触发 value-commit 交接帧：因子调整后能看清哪些数值动了 */}
        <div key={h.p50} className="value-commit fc-horizon-value" style={{ fontSize: 'var(--fs-3)', fontWeight: 700, color: 'var(--ink)', marginTop: 2 }}>{h.is_partial ? '待补齐资料' : pending ? '—' : fmtInt(h.p50, { unit })}</div>
        <div style={{ marginTop: 3, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {h.is_partial || h.is_actual ? <span className="fc-outcome-note">录入口径</span> : <ConfBadge level={h.confidence} />}
          {!h.is_partial && !h.is_actual && STATE_TEXT[h.state] && <span className={h.state === 'locked' ? 'fc-state fc-state-locked' : 'fc-state'}>{STATE_TEXT[h.state]}</span>}
        </div>
      </div>
    </Tooltip>
  );
}

// 「较中性」差值：提到模块级（2026-10-17），定义在组件体内时每次渲染都是新组件类型
function Delta({ v, unit, digits = 0 }) {
  if (v == null || Math.abs(v) < 0.5) return null;
  return (
    <span className="fc-delta" style={{ color: v > 0 ? 'var(--up)' : 'var(--down)' }}>
      较中性 {v > 0 ? '+' : ''}{digits ? v.toFixed(digits) : Math.round(v)}{unit}
    </span>
  );
}

/**
 * 达成概率 Hero：全年达成概率大数字 + 预测/目标 + 缺口提示。
 * 数据单调落定 480ms，不过冲；reduced-motion 下直接显示终值。
 */
export function AchievementHero({ ind, base }) {
  const fy = ind.achievement?.full_year;
  const cq = ind.achievement?.current_quarter;
  const prob = Math.round(fy?.prob_pct ?? 0);
  const yearH = ind.horizons?.find(h => h.key === 'full_year') || ind.horizons?.[3] || {};
  const yearP50 = yearH.p50 ?? null;
  const bP50 = base?.horizons?.find(h => h.key === 'full_year')?.p50 ?? base?.horizons?.[3]?.p50;
  const dP50 = bP50 != null && yearP50 != null ? yearP50 - bP50 : null;
  const gapText = fy?.gap == null ? '按当前趋势全年缺口 —'
    : fy.gap > 0 ? `按当前趋势全年预计缺口 ${fmtInt(fy.gap, { unit: ind.unit })}`
      : fy.gap < 0 ? `按当前趋势全年预计超目标 ${fmtInt(-fy.gap, { unit: ind.unit })}` : '按当前趋势全年预计恰好达标';
  if (!fy) return null;
  if (ind.basis?.insufficient_data && fy.state !== 'locked') {
    // 零实际：后端的 prob/gap 是「剩余时间按目标节奏」的占位值，大数字一挂上去就是结论
    return (
      <div className="fc-hero">
        <div className="fc-hero-h">
          <span className="fc-hero-t">{ind.name} · 全年目标达成概率</span>
          <span className="forecast-basis-tag">数据不足</span>
        </div>
        <div className="fc-hero-sub" style={{ marginTop: 6 }}>
          本季尚无实际录入，达成概率与缺口暂不给出；录入后自动恢复。目标 <b>{fmtInt(fy.target, { unit: ind.unit })}</b>
        </div>
      </div>
    );
  }
  if (fy.state === 'locked') {
    // 达成状态只说明已确认实际越过目标，全年收官数与超额仍然需要预测。
    return (
      <div className="fc-hero">
        <div className="fc-hero-h">
          <span className="fc-hero-t">{ind.name} · 全年预计收官</span>
          <MethodTag method={yearH.method} />
          <StateTag state="locked" />
          <AskButton className="ask-btn-head" context={`${ind.name} 全年目标已达成，预计收官 ${fmtInt(yearP50, { unit: ind.unit })}（${gapText}）`} />
        </div>
        <div className="fc-hero-row">
          <span className="fc-hero-n" style={{ color: 'var(--up)' }}><CountUp value={yearP50} duration={480} format={(value) => fmtInt(value)} /><i>{ind.unit}</i></span>
          <Delta v={dP50} unit={` ${ind.unit}`} digits={0} />
          <span className="fc-hero-sub">累计 <b>{fmtInt(fy.actual_ytd, { unit: ind.unit })}</b> / 目标 <b>{fmtInt(fy.target, { unit: ind.unit })}</b></span>
        </div>
        <SettleBand fan lo={yearH.p25} p50={yearP50} hi={yearH.p75} outerLo={yearH.p10} outerHi={yearH.p90} target={fy.target}
          labelP50={`预计收官 ${fmtInt(yearP50, { unit: ind.unit })}`} labelTarget={`目标 ${fmtInt(fy.target, { unit: ind.unit })}`}
          height={48} style={{ margin: '10px 0 2px' }} memoryKey={`fc-settle:${ind.name}`} />
        <div className="fc-hero-gap" style={{ color: fy.gap > 0 ? 'var(--down)' : 'var(--up)' }}>{gapText}</div>
        <div className="fc-hero-sub" style={{ marginTop: 6 }}>
          目标已达成，收官预测继续更新
          {yearH.interval_pct != null && <>{' · '}<Tooltip title={intervalText(yearH, ind.unit)}><span className="fc-qcard-help">区间 ±{Math.round(yearH.interval_pct)}%</span></Tooltip></>}
        </div>
      </div>
    );
  }
  const color = probColor(prob);
  const recordedReached = fy.actual_ytd != null && Number.isFinite(Number(fy.actual_ytd)) && Number(fy.target) > 0
    && (ind.basis?.direction === 'lower_better' ? Number(fy.actual_ytd) <= Number(fy.target) : Number(fy.actual_ytd) >= Number(fy.target));

  // 较中性的变化：概率差几个百分点、预测收官差多少
  const bfy = base?.achievement?.full_year;
  const dProb = bfy?.prob_pct != null ? Math.round(fy.prob_pct - bfy.prob_pct) : null;

  return (
    <div className="fc-hero">
      <div className="fc-hero-h">
        <span className="fc-hero-t">{ind.name} · 全年目标达成概率</span>
        <MethodTag method={yearH.method} />
        <span className="forecast-basis-tag">推算 · 非对账数字</span>
        {cq && <span className="fc-hero-q">本季 {Math.round(cq.prob_pct)}%</span>}
        <AskButton className="ask-btn-head" context={`${ind.name} 全年目标达成概率 ${prob}%${cq ? `、本季 ${Math.round(cq.prob_pct)}%` : ''}（${gapText}）`} />
      </div>
      <div className="fc-hero-row">
        <span className="fc-hero-n" style={{ color }}><CountUp value={prob} duration={480} format={(value) => Math.round(value)} /><i>%</i></span>
        <Delta v={dProb} unit="%" />
        <span key={`${yearP50}|${fy.target}`} className="fc-hero-sub value-commit">
          预测 <b>{fmtInt(yearP50, { unit: ind.unit })}</b> / 目标 <b>{fmtInt(fy.target, { unit: ind.unit })}</b>
          <Delta v={dP50} unit={` ${ind.unit}`} digits={0} />
        </span>
      </div>
      {/* 收敛带：区间宽度=可信度，目标位与区间的相对关系=能不能收官（见 SettleBand 注释） */}
      {recordedReached && <div className="fc-hero-sub">当前录入累计已达目标；全年概率是模型估计，不是对已录入完成率的重新判断。</div>}
      <SettleBand
        lo={yearH.p25} p50={yearP50} hi={yearH.p75} target={fy.target}
        labelP50={`预测 ${fmtInt(yearP50, { unit: ind.unit })}`} labelTarget={`目标 ${fmtInt(fy.target, { unit: ind.unit })}`}
        height={48} style={{ margin: '10px 0 2px' }}
        memoryKey={`fc-settle:${ind.name}`}
      />
      <div className="fc-hero-gap" style={{ color: fy.gap > 0 ? 'var(--down)' : 'var(--up)' }}>{gapText}</div>
    </div>
  );
}

/**
 * 历史准确率小卡（2026-09-03 二期 M-3）。
 * /forecast/accuracy 端点早就有，前端零调用——于是"这套预测到底准不准"没有任何出口，
 * 只能在 basis.backtest 里以一个 MAPE 标签露一小角。
 * 这里把回测摊开：整体误差 + 按「距季末天数」分层 + 样本量 + 可比口径版本。
 * 分层是关键：季末的样本天然准，混在一起看会高估季初的可信度。
 */
function AccuracyCard({ indicators, isAdmin }) {
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  // 依赖用名字串而不是数组引用：indicators 每次拖因子滑杆都换新数组，回测与因子无关，不该跟着重拉
  const namesKey = (indicators || []).filter((i) => PRIMARY.includes(i.name)).map((i) => i.name).join('|');
  const names = useMemo(() => (namesKey ? namesKey.split('|') : []), [namesKey]);
  useEffect(() => {
    if (!names.length) return undefined;
    let alive = true;
    Promise.all(names.map((n) => api
      .get('/forecast/accuracy', { params: { indicator: n, ...(isAdmin ? { scope_type: 'company', scope_id: 0 } : {}) } })
      .then((res) => (res.code === 0 ? { name: n, ...res.data } : null))
      .catch(() => null)))
      .then((list) => {
        if (!alive) return;
        const ok = list.filter(Boolean);
        setRows(ok);
        setFailed(ok.length === 0);   // 全部失败：给错误态，不能整张卡悄悄消失
      });
    return () => { alive = false; };
  }, [names, isAdmin]);

  if (failed) {
    return (
      <div className="fc-muted" style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)', padding: '4px 0 8px' }}>
        预测准确率暂时取不到（回测接口未响应），刷新后重试。
      </div>
    );
  }
  if (!rows || !rows.length) return null;
  const anySample = rows.some((r) => r.samples > 0);
  return (
    <PanelCard
      title={<span><LedgerIcon name="target" style={{ color: 'var(--graphite)', marginRight: 6 }} />历史准确率（回测）</span>}
      style={{ marginBottom: 12 }}
     className="surface-card ui-card">
      {/* 说明行写在卡体里：PanelCard 不认 subtitle 属性（会被原样透给 antd Card 后丢掉） */}
      <div style={{ fontSize: 'var(--fs-6)', color: 'var(--dim)', marginBottom: 8 }}>
        {anySample
          ? '已完结周期内的每份快照与最终实际对账 · MAPE 越小越准 · 按距季末天数分层：季初的误差才是季初的可信度'
          : '样本积累中：快照自 2026-08 起留存，首个可回测周期为 2026 Q3 完结之后'}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {rows.map((r) => (
          <div key={r.name} className="fc-chip" style={{ flex: 1, minWidth: 240, padding: '8px 10px', background: 'var(--sunk)', borderRadius: 0 }}>
            <div style={{ fontSize: 'var(--fs-6)', color: 'var(--dim)' }}>
              {r.name}
              {r.comparable_versions?.length > 1 && (
                <Tooltip title={`只与同口径世代的快照对账：${r.comparable_versions.join(' / ')}。跨口径的样本被剔除 ${fmtInt(r.excluded_samples)} 个。`}>
                  <span style={{ marginLeft: 6, color: 'var(--faint)', cursor: 'help' }}>口径 {r.comparable_versions.join('/')}</span>
                </Tooltip>
              )}
            </div>
            {r.samples > 0 ? (
              <>
                <div style={{ fontSize: 'var(--fs-3)', fontWeight: 700, color: 'var(--ink)', marginTop: 2 }}>
                  MAPE {r.overall_mape_pct}%<span style={{ fontSize: 'var(--fs-6)', fontWeight: 400, color: 'var(--faint)', marginLeft: 6 }}>{r.samples} 个样本</span>
                </div>
                <div style={{ marginTop: 4, display: 'flex', gap: 10, fontSize: 'var(--fs-6)', color: 'var(--dim)', flexWrap: 'wrap' }}>
                  {(r.buckets || []).map((b) => (
                    <span key={b.key}>距季末{b.label} <b style={{ color: 'var(--ink)' }}>{b.mape_pct == null ? '—' : `${b.mape_pct}%`}</b>
                      <i style={{ color: 'var(--faint)', fontStyle: 'normal' }}>（{b.samples}）</i>
                    </span>
                  ))}
                </div>
              </>
            ) : (
              <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)', marginTop: 4 }}>暂无可对账样本（需要一个已完结且有快照的周期）</div>
            )}
          </div>
        ))}
      </div>
    </PanelCard>
  );
}

function WowTag({ wow }) {
  if (wow?.revised) {
    // 两份快照之间「已完结季度实际 / 目标」被改过：相减得到的含录入修订量，不是业务变化。
    // 8/26 运营组 Q1/Q2 GMV 由 12.19/9.59 改成 125/840，次日全年 P50 +21.7%，
    // 其中 +19.7pp 来自这次修订、只有 +0.8pp 是预测本身动了。
    return (
      <Tooltip title={`上周快照之后，已完结季度的实际或目标被修订过（${wow.from} → ${wow.to}）。两份预测不同底，差值含数据修订量，不能当作业务变化读。`}>
        <Tag color="var(--mute)" style={{ marginLeft: 6 }}>较上周 {wow.pct == null ? '—' : `${wow.pct > 0 ? '+' : ''}${wow.pct.toFixed(1)}%`} · 含数据修订</Tag>
      </Tooltip>
    );
  }
  if (wow?.incomparable) {
    // 有上周快照但模型版本已变：不给百分比，明说不可比，措辞与经营周报一致
    return (
      <Tooltip title="上周快照来自不同的预测模型版本，两者相减得到的是模型差异而非业务变化；新版本攒满一天后改与新版本首份快照比较">
        <Tag color="var(--mute)" style={{ marginLeft: 6 }}>较上周 模型版本变更·不可比</Tag>
      </Tooltip>
    );
  }
  if (!wow || wow.pct == null) return null;
  const flat = Math.abs(wow.pct) < 0.5;
  // 上升=达成红，下降=落后绿，持平中性
  const color = flat ? 'var(--mute)' : wow.pct > 0 ? 'var(--up)' : 'var(--down)';
  const arrow = flat ? '≈' : wow.pct > 0 ? '↑' : '↓';
  return (
    <Tooltip title={`全年预测 P50 较 ${wow.from} 快照:${fmtInt(wow.oldP50)} → ${fmtInt(wow.newP50)}${wow.rebased ? '（模型更新后，基准取新版本第一份快照）' : ''}`}>
      <Tag color={color} style={{ marginLeft: 6 }}>{wow.rebased ? `较 ${String(wow.from).slice(5)}` : '较上周'} {arrow} {flat ? '持平' : `${Math.abs(wow.pct).toFixed(1)}%`}</Tag>
    </Tooltip>
  );
}

/**
 * 数据口径标（2026-09-03 二期 S-1/S-3）。
 * 收官预测现在按「实际值最后一次变化那天」的观测口径算：没录入的日子是未知，不是零。
 * 这两件事必须让人看得见，否则「为什么今天的数和昨天一样」会被当成系统卡住：
 *  · 数据不足：本季一条实际都没录，p50 只是占位值，不作达成判断；
 *  · 数据陈旧：观测点离今天太久，后面那段是外推出来的。
 */
function DataBasisTag({ b }) {
  if (b?.insufficient_data) {
    return (
      <Tooltip title="本季尚无实际值录入，数字按先验持有、不随日历下滑，并且不参与告警。">
        <Tag color="var(--mute)" style={{ marginLeft: 6 }}>数据不足 · 不作达成判断</Tag>
      </Tooltip>
    );
  }
  if (b?.stale_days >= 7 && b?.data_as_of) {
    return (
      <Tooltip title={`本季实际值最后一次变化在 ${b.data_as_of}（${b.stale_days} 天前）。收官预测按那天的流速外推到季末，未录入的日子按「未知」处理而不是按零，因此这个数在下次录入前不会逐日下滑。`}>
        <Tag color="var(--mute)" style={{ marginLeft: 6 }}>数据截至 {b.data_as_of} · {b.stale_days} 天未更新</Tag>
      </Tooltip>
    );
  }
  return null;
}

export function IndicatorCard({ ind, index = 0, wow, base }) {
  const b = ind.basis || {};
  const fy = ind.achievement?.full_year;
  const yearP50 = ind.horizons?.[3]?.p50 || 0;
  const att = b.attainment_pct;
  const pace = att == null ? 'mute' : paceTokenName(att, b.time_progress_pct);
  const paceText = pace === 'upSoft' ? 'upSoftText' : pace === 'mute' ? 'faint' : pace;
  const outcome = ind.annual_outcome;
  return (
    <Card size="small" className={["fc-card", 'ui-card'].filter(Boolean).join(' ')} style={{ marginBottom: 12, '--stagger-index': index }} title={
      <span>{ind.name} <span style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)', fontWeight: 400 }}>{ind.unit}</span>
        {!outcome && att != null && <Tag style={{ marginLeft: 8, color: `var(--${paceText})` }}>本季达成 {att}%{pace === 'down' ? ' · 慢于进度' : pace === 'upSoft' ? ' · 接近进度' : ''}</Tag>}
        {!outcome && <WowTag wow={wow} />}
        <ModelBadges ind={ind} />
        {!outcome && <span style={{ marginLeft: 6 }}><MethodTag method={b.method} /></span>}
        {!outcome && STATE_TEXT[b.quarter_state] && <span style={{ marginLeft: 6 }}><StateTag state={b.quarter_state} /></span>}
        <DataBasisTag b={b} />
        {b?.unit_conflict && (
          <Tooltip title={`同名指标在不同部门录的单位不一致（${b.unit_conflict.unit || '—'} vs ${(b.unit_conflict.others || []).join('/') || '—'}），单位不同的行已剔除，本卡数字不含它们`}>
            <Tag color="var(--mute)" style={{ marginLeft: 6 }}>单位冲突·已剔除 {Array.isArray(b.unit_conflict.dropped) ? b.unit_conflict.dropped.length : (b.unit_conflict.dropped ?? '')} 行</Tag>
          </Tooltip>
        )}
      </span>
    } extra={<span style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>{outcome ? '历史年度 · 录入口径' : <>实际 {fmtInt(b.current_actual)} / 目标 {fmtInt(b.current_target)} · 用增速 {b.applied_growth_pct}%</>}</span>}>
      {outcome && <div className="fc-annual-outcome" role="status">
        <strong style={{ color: outcome.status === 'achieved' ? 'var(--up)' : outcome.status === 'not_achieved' ? 'var(--down)' : 'var(--faint)' }}>
          {outcome.status === 'achieved' ? '全年已达成' : outcome.status === 'not_achieved' ? '全年未达成' : '全年资料不完整'}
        </strong>
        <span>{outcome.complete ? `已录入实际 ${fmtInt(outcome.actual, { unit: ind.unit })} / 目标 ${fmtInt(outcome.target, { unit: ind.unit })}，不再作预测概率判断。` : '请在「指标与目标」核对各季度目标、实际及单位；补齐前不作全年达成判断。'}</span>
      </div>}
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={10}>
          <div className="fc-horizon-grid">
            {ind.horizons.map(h => <HorizonChip key={h.key} h={h} unit={ind.unit} />)}
          </div>
        </Col>
        <Col xs={24} lg={14}>
          <QuarterBars
            items={ind.quarter_projection || []}
            unit={ind.unit}
            currentActual={b.current_actual}
            baseItems={base?.quarter_projection || null}
          />
          {/* 口径行：全年目标怎么来的、累计到哪、预测收官多少、缺口多大（方案 §4.3） */}
          {fy && (
            <div className="qb-basis">
              年目标 <b>{fmtInt(fy.target)}</b> = 各季目标之和 · 累计实际{' '}
              <b>{fmtInt(fy.actual_ytd)}</b>
              {fy.target > 0 && fy.actual_ytd != null
                ? `（${((fy.actual_ytd / fy.target) * 100).toFixed(1)}%）` : ''}
              {ind.basis?.insufficient_data
                ? <>{' · '}本季尚无实际录入，收官与缺口暂不给出</>
                : (
                  <>
                    {' · '}预测年收官 <b>{fmtInt(yearP50)}</b>
                    {fy.gap == null ? null : fy.gap > 0
                      ? <span className="short">（缺口 {fmtInt(fy.gap)}）</span>
                      : <span className="surplus">（超目标 {fmtInt(-fy.gap)}）</span>}
                  </>
                )}
              {' · 单位：'}{ind.unit}
            </div>
          )}
        </Col>
      </Row>
      {!outcome && <BacktestLine bt={ind.backtest} />}
    </Card>
  );
}

const neutralFactors = (f) => f.scenario === 'neutral' && f.global_growth == null && f.season_factor === 1 && f.event_pct === 0;
const describeFactors = (f) => [
  SCENARIOS.find((x) => x.value === f.scenario)?.label,
  f.global_growth == null ? '历史环比' : `环比 ${fmtSignedPct(f.global_growth)}`,
  `季节 ${f.season_factor.toFixed(2)}×`, `事件 ${fmtSignedPct(f.event_pct)}`,
].join(' · ');

function LiveForecastPage() {
  const { mode } = useTheme();
  const [result, setResult] = useState(null);
  const data = result?.data;
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState({ scenario: 'neutral', growth: 0, season: 100, event: 0 });
  const { scenario, growth, season, event } = settings;
  // 影响因素默认收成一行参数条（2026-09-23）：此前四根滑杆整块占首屏，达成概率要往下翻才看得到
  const [factorsOpen, setFactorsOpen] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const reqSeq = useRef(0);   // 因子请求序号：只接受最后一次的响应
  const { user } = useAuth();
  const isAdmin = ['admin', 'super_admin'].includes(user?.role);

  // "较上周"数据:拉近 14 天快照,取每个指标最新一行 vs ≥7 天前最近一行。
  // 后端对部门用户强制收窄到本部门 scope,传参会被忽略,无越权面。
  const [wowMap, setWowMap] = useState({});
  useEffect(() => {
    // 全量账号（含督导）请求公司视角；部门账号由后端强制收窄。
    const params = { days: 14, scope_type: 'company', scope_id: 0 };
    api.get('/forecast/snapshots', { params }).then((res) => {
      if (res.code !== 0 || !Array.isArray(res.data)) return;
      const byInd = new Map();
      for (const r of res.data) {
        if (!byInd.has(r.indicator)) byInd.set(r.indicator, []);
        byInd.get(r.indicator).push(r); // 已按 snapshot_date ASC 返回
      }
      const map = {};
      for (const [name, rows] of byInd) {
        const latest = rows[rows.length - 1];
        if (!latest || latest.p50_year == null) continue;
        const cutoff = new Date(new Date(latest.snapshot_date).getTime() - 7 * 86400000).toISOString().slice(0, 10);
        // 只跟**同一模型版本**的快照比。跨版本相减出来的不是业务变化而是口径切换：
        // 实测 v3(GMV=拓展+运营) 比 v1(含学习会员) 会印出约 −20% 的假跌，
        // 而同一天服务端的经营周报走的是「口径变更、不可比」。两个出口不能各说各话。
        // 2026-10：只比同一模型版本（与服务端告警/周报一致）。公式一换，p50 一夜之间变一截，
        // 相减得到的是「模型差」不是业务变化（9/4 v8 上线当天 7 条假下修）。
        // 7 天前那份是旧版本时，改用「新版本最早的一份」作基准（窗口缩短，标签写明起点），不至于失明一周。
        const sameVer = (r) => r.model_version == null || latest.model_version == null || r.model_version === latest.model_version;
        const prevRows = rows.filter((r) => r.snapshot_date <= cutoff && r.p50_year != null && sameVer(r));
        let prev = prevRows[prevRows.length - 1];
        let rebased = false;
        if (!prev) {
          const firstSame = rows.find((r) => r.snapshot_date > cutoff && r.snapshot_date < latest.snapshot_date && r.p50_year != null && sameVer(r));
          if (firstSame && rows.some((r) => r.snapshot_date <= cutoff && r.p50_year != null)) { prev = firstSame; rebased = true; }
        }
        if (!prev) {
          // 有历史快照但全被版本护栏挡下 → 明确标为不可比，而不是悄悄不显示
          const anyOlder = rows.some((r) => r.snapshot_date <= cutoff && r.p50_year != null);
          if (anyOlder) map[name] = { incomparable: true, from: cutoff };
          continue;
        }
        // 上周基数为 0：算不出百分比，但这不是「版本变更」，不打不可比标签（复审 R3）
        if (!(Number(prev.p50_year) > 0)) continue;
        // 数据修订护栏：两份快照之间「已完结季度实际 / 本季目标」变了，差值里含的是录入修订，
        // 不是业务变化。字段随快照下发（后端 012 迁移新增列）；老快照没有这两列时按原样显示。
        const changed = (f) => prev[f] != null && latest[f] != null
          && Math.abs(Number(latest[f]) - Number(prev[f])) > Math.max(0.05, Math.abs(Number(prev[f])) * 1e-3);
        const revised = changed('actual_completed_sum') || changed('current_target');
        map[name] = {
          pct: ((Number(latest.p50_year) - Number(prev.p50_year)) / Number(prev.p50_year)) * 100,
          from: prev.snapshot_date, to: latest.snapshot_date,
          oldP50: Number(prev.p50_year), newP50: Number(latest.p50_year), revised, rebased,
        };
      }
      setWowMap(map);
    }).catch(() => { /* 快照未生成时静默,不影响主预测 */ });
  }, [isAdmin]);

  // growth=0 时传 null：让后端回退到"历史季度环比"基准；滑杆只在用户主动调整时才覆盖
  // ── 影响因素的口径拆解（供问号与公式行使用）──────────────────────────
  // 后端 basis 已经把历史环比与实际生效增速算好了，前端不再自己推一遍，
  // 免得两处算法漂移（上一次预测比主控台乐观 6.6% 就是这么来的）。
  const SCENARIO_BIAS = { optimistic: 10, neutral: 0, conservative: -10 };
  const gmvBasis = data?.indicators?.find((i) => i.name === 'GMV')?.basis
    || data?.indicators?.[0]?.basis || null;
  // v10 起实际生效的是「收缩后」的历史环比（g·n/(n+4)），参数条与公式行显示它，原始值进悬停
  const basisGrowth = gmvBasis?.hist_qoq_shrunk_pct ?? gmvBasis?.hist_qoq_pct ?? null;
  const appliedGrowth = (growth === 0 ? (basisGrowth ?? 0) : growth)
    + SCENARIO_BIAS[scenario] + event;
  // 季节比的文案必须与「库里到底有没有上年数据」一致（2026-09-03 二期 M-8）：
  // 上年（2025）各季实际在库里是零行，season_source 因此恒为 'none'，
  // 而页面此前仍在解释「系统另有一道自动季节比」——一个永远不会发生的承诺。
  const seasonOn = !!gmvBasis?.season_source && gmvBasis.season_source !== 'none';
  const seasonSourceText = seasonOn
    ? `自动季节比已启用（来源：${gmvBasis.season_source}）`
    : '上年各季实际尚未入库，自动季节比未启用（按 1.00× 处理），补齐上年数据后自动生效';
  const seasonAutoText = seasonOn ? '（另有自动季节比）' : '（无自动季节比：上年数据未入库）';

  const factors = useMemo(() => ({
    scenario, global_growth: growth === 0 ? null : growth, season_factor: season / 100, event_pct: event,
  }), [scenario, growth, season, event]);
  const changeFactor = (key) => (value) => {
    if (settings[key] === value) return;
    // 先作废旧响应，再进入防抖窗口。此时旧请求即使完成，也不能覆盖结果或关闭加载提示。
    ++reqSeq.current;
    setLoading(true);
    setLoadError(null);
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  // 首屏中性结果兼作基线；仅首屏未完成就调参时另取一份。
  const [baseline, setBaseline] = useState(null);
  const isNeutral = neutralFactors(factors);
  useEffect(() => {
    if (isNeutral || baseline) return undefined;
    let active = true;
    api.post('/dashboard/forecast', { factors: {} })
      .then((res) => { if (active && res.code === 0) setBaseline(res.data); })
      .catch(() => { /* 基线暂缺时隐藏比较值 */ });
    return () => { active = false; };
  }, [isNeutral, baseline]);

  const fetchForecast = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await api.post('/dashboard/forecast', { factors });
      if (seq !== reqSeq.current) return;
      if (res.code !== 0) throw new Error(res.message || '预测服务未返回结果');
      setResult({ data: res.data, factors });
      if (neutralFactors(factors)) setBaseline(res.data);
    } catch (err) {
      if (seq === reqSeq.current) setLoadError(notifyFetchError(err, '获取经营预测失败'));
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [factors]);

  useEffect(() => {
    const t = setTimeout(fetchForecast, 350);
    return () => { clearTimeout(t); reqSeq.current += 1; };
  }, [fetchForecast]);

  const showingNeutral = !result || neutralFactors(result.factors);
  const baseOf = useCallback((name) => (showingNeutral || !baseline) ? null
    : (baseline.indicators || []).find((i) => i.name === name) || null, [baseline, showingNeutral]);

  const primary = useMemo(() => (data?.indicators || []).filter(i => PRIMARY.includes(i.name)), [data]);
  const others = useMemo(() => (data?.indicators || []).filter(i => !PRIMARY.includes(i.name)), [data]);
  const heroes = useMemo(() => primary.filter(i => i.achievement?.full_year), [primary]);

  // 子弹图行：只收「越高越好」且有全年目标的指标。
  // 反向指标（客诉率这类越低越好的）不能用同一套表达——"缺口"和"达成概率"的方向相反，
  // 混在一张表里排序会把"客诉率达标"读成"离目标最远"。
  const bulletRows = useMemo(() => (data?.indicators || [])
    .map((i) => {
      const fy = i.achievement?.full_year;
      if (!fy || !(fy.target > 0)) return null;
      if (i.basis?.direction === 'lower_better') return null;
      return {
        name: i.name,
        unit: i.unit || '万元',
        actual: fy.actual_ytd ?? null,
        forecast: i.horizons?.[3]?.p50 ?? null,
        target: fy.target,
        gap: fy.gap,
        prob: fy.prob_pct,
      };
    })
    .filter(Boolean)
    .sort((a, b) => (b.gap ?? -Infinity) - (a.gap ?? -Infinity)), [data]);

  // 目标没覆盖全年的指标：不进对照表，但要在表下点名——悄悄不显示，读的人会以为系统漏了它
  const partialTargetNotes = useMemo(() => (data?.indicators || [])
    .filter((i) => i.achievement?.full_year_target_note)
    .map((i) => ({ name: i.name, ...i.achievement.full_year_target_note })), [data]);

  return (
    <div data-forecast-theme={mode} className={["app-page", 'ui-page-forecast'].filter(Boolean).join(' ')}>
      <PageHeader help="forecast" title="经营预测" subtitle="推算、非对账数字 · 本季度流速 + 历史环比 + 可调因素" />

      {/* 主动预测告警横幅（每日 18:30 自动检测;admin 可管理规则/立即检测） */}
      <ForecastAlertBanner isAdmin={isAdmin} />

      {/* 参数条：一行说清当前按什么参数在算；要调再展开四根滑杆 */}
      <div className={factorsOpen ? 'fc-param fc-param-open' : 'fc-param'}>
        <span className="fc-param-k"><LedgerIcon name="bolt" style={{ color: 'var(--graphite)' }} />影响因素</span>
        <span className="fc-param-v">情景 <b>{(SCENARIOS.find((x) => x.value === scenario) || {}).label || '中性'}</b></span>
        <span className="fc-param-v">季度环比 <b>{growth === 0 ? `历史 ${fmtSignedPct(basisGrowth)}` : `手工 ${fmtSignedPct(growth)}`}</b></span>
        <span className="fc-param-v">季节 <b>{(season / 100).toFixed(2)}×</b></span>
        <span className="fc-param-v">事件 <b>{event > 0 ? '+' : ''}{event}%</b></span>
        <span className="fc-param-sum">合计增速 <b>{fmtSignedPct(appliedGrowth)}</b></span>
        {!isNeutral && <span className="fc-param-flag">已调整</span>}
        <button type="button" className="link-btn fc-param-btn" aria-expanded={factorsOpen} aria-controls="fc-factors"
          onClick={() => setFactorsOpen((v) => !v)}>{factorsOpen ? '收起' : '调整因素'}</button>
      </div>

      {factorsOpen && <Card size="small" style={{ marginBottom: 16 }} id="fc-factors"
        title={<span><LedgerIcon name="bolt" style={{ color: 'var(--graphite)', marginRight: 6 }} />影响因素
          <Tooltip title="预测基准 = 本季度收官 + 历史季度环比。本季收官 = 已录入实际 + 剩余时间按「实际流速与目标节奏的混合」补齐；流速取自最后一次录入那天的进度，季初偏目标、季末偏流速。下面的因素叠加在基准之上，实时重算。"><LedgerIcon name="info" style={{ color: 'var(--faint)', marginLeft: 6 }} /></Tooltip>
        </span>} className="ui-card">
        <Row gutter={[20, 24]} align="top">
          <Col xs={24} sm={12} xl={6}>
            <div className="fc-flabel">情景
              <FactorHelp title="情景"
                formula="直接给「合计季度环比增速」加减 10 个百分点：乐观 +10、中性 0、保守 −10。它与下面的增速、事件是相加关系，不是相乘。"
                idle="中性（+0）。"
                range="乐观 / 中性 / 保守三档，粒度固定 ±10 个百分点；要更细的调整用旁边的增速滑杆。"
                effect="全部指标、全部未来季度的预测值与达成概率，以及首页速览里的预测收官。" />
            </div>
            <Segmented options={SCENARIOS} value={scenario} onChange={changeFactor('scenario')} block  className="ui-field"/>
            <div className="fc-fhint">乐观 / 保守 = 增速 ±10 个百分点</div>
          </Col>
          <Col xs={24} sm={12} xl={6} style={{ paddingLeft: 20, paddingRight: 20 }}>
            <div className="fc-flabel">季度环比增速：<b>{growth === 0 ? '未调整' : `${growth > 0 ? '+' : ''}${growth}%`}</b>
              <FactorHelp title="季度环比增速"
                formula="未来第 n 季 = 本季收官值 × (1 + 合计增速)ⁿ × 季节系数。这里设的值会「替换掉」系统自己算的历史环比。"
                idle={`停在 0 = 未调整，此时用历史环比${basisGrowth != null ? `（当前 ${basisGrowth > 0 ? '+' : ''}${basisGrowth}%）` : ''}，而不是当成增速 0%。`}
                range="−50% 到 +100%，步长 5%。负值表示预期逐季下滑。"
                effect="越靠后的季度被放大得越厉害（指数），Q4 的敏感度远高于 Q3。" />
            </div>
            <Slider min={-50} max={100} step={5} value={growth} onChange={changeFactor('growth')} marks={{ '-50': '-50%', 0: '未调整', 100: '+100%' }} />
          </Col>
          <Col xs={24} sm={12} xl={6} style={{ paddingLeft: 20, paddingRight: 20 }}>
            <div className="fc-flabel">季节系数：<b>{(season / 100).toFixed(2)}×</b>
              <FactorHelp title="季节系数"
                formula="乘在预测值上（不是加进增速）：预测 = … × 自动季节比 × 本系数。"
                idle={`1.00×，即不额外调整。自动季节比要按去年同指标各季占比推算，需要上年至少 3 个已结季度的实际值；当前${seasonSourceText}。`}
                range="0.50×–1.50×，步长 0.05。1.20× 表示比常规季节水平再高两成。"
                effect="只影响未来季度的预测值，不改变已结季度的实际值，也不改变本季至今。" />
            </div>
            <Slider min={50} max={150} step={5} value={season} onChange={changeFactor('season')} marks={{ 50: '0.5', 100: '1.0', 150: '1.5' }} />
          </Col>
          <Col xs={24} sm={12} xl={6} style={{ paddingLeft: 20, paddingRight: 20 }}>
            <div className="fc-flabel">事件加成：<b>{event > 0 ? '+' : ''}{event}%</b>
              <FactorHelp title="事件加成"
                formula="与情景、增速一起相加成「合计增速」，再按季数复利。"
                idle="0%，即不考虑额外事件。"
                range="−50% 到 +50%，步长 5%。已知的大促、政策变化、新渠道上线放正值；砍投放、渠道关停放负值。"
                effect="和增速同一条路径，因此同样是越靠后的季度影响越大；如果这个事件只影响一个季度，用它会偏高，建议改用单指标增速覆盖。" />
            </div>
            <Slider min={-50} max={50} step={5} value={event} onChange={changeFactor('event')} marks={{ '-50': '-50%', 0: '0', 50: '+50%' }} />
          </Col>
        </Row>
        {/* 把「这个增速到底是怎么来的」当场算给用户看，而不是让他们对着四个滑杆猜 */}
        <div className="fc-formula">
          <span>合计季度环比增速 =</span>
          <b>{growth === 0 ? `历史环比 ${fmtSignedPct(basisGrowth)}` : `手工增速 ${fmtSignedPct(growth)}`}</b>
          <i>+</i><b>情景 {fmtSignedPct(SCENARIO_BIAS[scenario])}</b>
          <i>+</i><b>事件 {fmtSignedPct(event)}</b>
          <i>=</i><b className="fc-formula-sum">{fmtSignedPct(appliedGrowth)}</b>
          <em>再乘季节系数 {(season / 100).toFixed(2)}×{seasonAutoText}</em>
        </div>
      </Card>}

      {data && (loading || loadError) && (
        <div role={loadError ? 'alert' : 'status'} style={{
          display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12,
          color: 'var(--dim)', fontSize: 'var(--fs-5)', fontVariantNumeric: 'tabular-nums',
        }}>
          <strong>{loading ? '正在重新计算…' : loadError}</strong>
          <span>当前显示上次结果（{describeFactors(result.factors)}）</span>
          {loadError && <Button size="small" className="ui-control" onClick={fetchForecast}>重试</Button>}
        </div>
      )}
      <Spin spinning={!data && loading}>
        {!data && loadError ? (
          <EmptyState variant="error" title="经营预测没能加载出来" reason={loadError}
            extra={<Button onClick={fetchForecast} className="ui-control">重试</Button>} />
        ) : !data && loading ? (
          /* 加载支必须排在空态之前。预测走 120s 长任务超时、慢响应是常态，
             而 Spin 只是半透明遮罩、下面那句空态文字照样清晰可读 ——
             网络一慢页面就断言「你没录数据」，而数据正在路上。 */
          <PageSkeleton variant="list" />
        ) : !data ? <EmptyState variant="data" title="还没有可预测的基数" reason="预测需要本季已录入的指标实际值。请先在「指标与目标」录入本季数据。" /> : (
          <>
            <div style={{ marginBottom: 12, fontSize: 'var(--fs-5)', color: 'var(--dim)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Tag>锚点 {data.as_of}</Tag>
              <span>本季 {data.current_quarter} · 时间进度 {data.quarter_time_progress_pct}%</span>
              <span>· 年度时间进度 {data.year_time_progress_pct}%</span>
            </div>
            {data.quarter_switch?.note && <div className="fc-switch" role="note">{data.quarter_switch.note}</div>}

            {/* 目标达成概率 Hero */}
            {heroes.length > 0 && (
              <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
                {heroes.map(ind => <Col xs={24} md={24 / Math.min(heroes.length, 2)} key={ind.name}><AchievementHero ind={ind} base={baseOf(ind.name)} /></Col>)}
              </Row>
            )}

            {/* 本季卡（v10）：扇形条 + 区间 + 达成概率 / 状态 + 回测 */}
            {primary.length > 0 && (
              <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
                {primary.map((ind) => <Col xs={24} md={24 / Math.min(primary.length, 2)} key={`q-${ind.name}`}><QuarterHero ind={ind} /></Col>)}
              </Row>
            )}

            {/* 主角之后紧跟主角的分周期明细（2026-09-06 用户反馈「主次不分」：此前中间隔着对照表、准确率、路径、AI 四块） */}
            {primary.length > 0 && (
              <div className="section-title">
                {primary.map((i) => i.name).join(' / ')} · 分周期预测
                <span className="section-title-sub">本季 / 下季 / 半年 / 全年四个周期各一个区间，右侧四根柱是各季度预测 vs 目标</span>
              </div>
            )}
            {primary.map((ind, i) => <IndicatorCard key={ind.name} ind={ind} index={i} wow={wowMap[ind.name]} base={baseOf(ind.name)} />)}

            {/* 达标路径(反解) + AI 诊断 */}
            <PathToTargetPanel indicators={data.indicators} />
            <AiDiagnosisCard factors={result.factors} />

            {/* 历史准确率（回测）：这套预测过去准不准，是读上面所有数字的前提 */}
            <AccuracyCard indicators={data.indicators} isAdmin={isAdmin} />

            {/* 全指标横向对照（方案 §4.3 底部）：同一张表里比"谁缺口最大、谁概率最低"。
                默认收起：它是对上面所有指标的一张汇总尺，不是新的预测 */}
            {bulletRows.length > 0 && (
              <Collapse ghost style={{ marginTop: 4 }} items={[{
                key: 'bullet',
                label: (
                  <span className="section-title" style={{ margin: 0 }}>
                    全年收官对照
                    <span className="section-title-sub">把所有有全年目标的指标放在同一把尺上比「离目标多远」，不比金额大小 · {bulletRows.length} 项
                      {showingNeutral ? ' · 中性情景' : ` · 当前情景（${describeFactors(result.factors)}）`}
                    </span>
                  </span>
                ),
                children: (
                  <>
                    <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', margin: '0 0 8px' }}>
                      读法：每行一条尺，条长 = 预计收官 ÷ 全年目标，竖线是目标位（100%）；条没到竖线就是有缺口，越短缺口越大。各指标量级不同，条按各自目标归一，所以只能比「远近」，不能比「大小」。
                    </div>
                    <BulletTable rows={bulletRows} />
                    {partialTargetNotes.length > 0 && (
                      <div className="fc-partial-note">
                        未列入全年对照（目标未覆盖全年，不作达成判断）：
                        {partialTargetNotes.map((n, i) => (
                          <span key={n.name}>{i ? '、' : ''}{n.name}<em>目标仅 {n.target_quarters} 季</em></span>
                        ))}
                      </div>
                    )}
                  </>
                ),
              }]} />
            )}

            {/* 各部门产值预测（分组）：每部门一张表，本季达成率用条对着时间进度看，不再只是几行黑字 */}
            {(data.dept_groups || []).length > 0 && (
              <>
                <div className="section-title">
                  各部门产值预测
                  <span className="section-title-sub">各部门 KPI 即该组产值 · 本季收官 / 全年（中性情景）· 达成率条上竖线为时间进度 {data.quarter_time_progress_pct}%</span>
                </div>
                <div className="dg">
                  {data.dept_groups.map((g) => (
                    <div className="dg-cell" key={g.dept_id}>
                      <div className="dg-title">{g.dept_name}</div>
                      <div className="dg-head"><span>指标</span><span>本季收官</span><span>全年</span><span>本季达成</span></div>
                      {g.indicators.map((ind) => {
                        const att = ind.attainment_pct;
                        const tp = Number(data.quarter_time_progress_pct) || 0;
                        const tone = att == null ? 'mute' : paceTokenName(att, tp);
                        const textTone = tone === 'upSoft' ? 'upSoftText' : tone;
                        return (
                          <div className="dg-row" key={ind.name}>
                            <span className="dg-name">{ind.name}<em>{ind.unit}</em></span>
                            <span className="dg-num">{ind.current_quarter_close != null ? fmtInt(ind.current_quarter_close) : '—'}</span>
                            <span className="dg-num">{ind.annual_outcome?.status === 'unknown' ? '待补齐' : fmtInt(ind.full_year)}{!ind.annual_outcome && <ConfBadge level={ind.confidence} />}</span>
                            <span className="dg-att">
                              {att == null ? <i className="dg-att-none">未设目标</i> : (
                                <>
                                  <span className="dg-track"><i style={{ width: `${Math.max(0, Math.min(100, att))}%`, background: `var(--${tone})` }} /><b style={{ left: `${Math.max(0, Math.min(100, tp))}%` }} /></span>
                                  <b style={{ color: `var(--${textTone})` }}>{Number(att).toFixed(0)}%</b>
                                </>
                              )}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </>
            )}

            {others.length > 0 && (
              <Collapse ghost items={[{ key: 'others', label: <span>其他指标预测 <span style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>{others.length}</span></span>, children: others.map(ind => <IndicatorCard key={ind.name} ind={ind} wow={wowMap[ind.name]} base={baseOf(ind.name)} />) }]} />
            )}

            {data.cps_linkage && (
              <PanelCard title={<span><LedgerIcon name="rise" style={{ color: COLORS.success, marginRight: 6 }} />CPS 业务联动 · 参考</span>}
                subtitle={`日流速模型，仅供参考；CPS GMV 卡以手工录入为准 · 锚点 ${data.cps_linkage.as_of} · 续费日均 ${fmtYuan(data.cps_linkage.renewal_daily)} / 新签日均 ${fmtYuan(data.cps_linkage.newsign_daily)}`} style={{ marginTop: 12 }} className="surface-card ui-card">
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {data.cps_linkage.horizons.map(h => (
                    <div key={h.key} className="fc-chip" style={{ flex: 1, minWidth: 130, padding: '8px 10px', background: 'var(--sunk)', borderRadius: 0 }}>
                      <div style={{ fontSize: 'var(--fs-6)', color: 'var(--dim)' }}>{h.label}</div>
                      <div style={{ fontSize: 'var(--fs-3)', fontWeight: 700, color: 'var(--ink)', marginTop: 2 }}>{fmtYuan(h.p50)}</div>
                      <ConfBadge level={h.confidence} />
                    </div>
                  ))}
                </div>
              </PanelCard>
            )}

            <div style={{ marginTop: 10, fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>
              * 所有预测均为推算、非对账数字；悬停各周期卡可看预测区间。本季已过 {data.quarter_time_progress_pct}%，越靠后的季度越依赖外推与因素假设。
              <br />
              * 收官预测按「实际值最后一次录入」的口径算：没录入的日子按未知处理，因此在下一次录入之前，这些数字不会逐日下滑。
            </div>
          </>
        )}
      </Spin>
    </div>
  );
}

export default function ForecastPage() {
  return <ForecastPeriodBoundary kind="business"><LiveForecastPage /></ForecastPeriodBoundary>;
}
