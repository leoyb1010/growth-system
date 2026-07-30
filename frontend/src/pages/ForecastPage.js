import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card, Row, Col, Segmented, Slider, Spin, Empty, Tag, Tooltip, Collapse, message } from 'antd';
import { InfoCircleOutlined, ThunderboltOutlined, RiseOutlined, ApartmentOutlined, AimOutlined } from '@ant-design/icons';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent, MarkLineComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { api } from '../hooks/useAuth';
import useSettleNumber from '../components/ui/motion/useSettleNumber';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';

echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, CanvasRenderer]);

const COLORS = { primary: '#3B5AFB', success: '#16A34A', warning: '#F59E0B', error: '#DC2626', purple: '#8B5CF6', muted: '#9CA3AF' };
const CONF = { high: { label: '高置信', color: COLORS.success }, medium: { label: '中置信', color: COLORS.warning }, low: { label: '低·情景参考', color: COLORS.muted } };
const SCENARIOS = [{ label: '保守', value: 'conservative' }, { label: '中性', value: 'neutral' }, { label: '乐观', value: 'optimistic' }];
const PRIMARY = ['GMV', '净利润'];

const fmt = (v, unit) => {
  const n = Number(v || 0);
  const s = Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}万` : `${Math.round(n)}`;
  return unit ? `${s}${unit}` : s;
};

const probColor = (p) => (p >= 70 ? COLORS.success : p >= 40 ? COLORS.warning : COLORS.error);

function ConfBadge({ level }) {
  const c = CONF[level] || CONF.low;
  return <span style={{ fontSize: 11, fontWeight: 600, color: c.color, background: `${c.color}1A`, padding: '2px 8px', borderRadius: 6 }}>{c.label}</span>;
}

function HorizonChip({ h, unit }) {
  return (
    <div className="fc-chip" style={{ flex: 1, minWidth: 0, padding: '8px 10px', background: 'var(--bg-muted)', borderRadius: 8 }}>
      <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{h.label}</div>
      {/* key 变化触发 value-commit 交接帧：因子调整后能看清哪些数值动了 */}
      <div key={h.p50} className="value-commit" style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-1)', marginTop: 2 }}>{fmt(h.p50, unit)}</div>
      <div style={{ fontSize: 10, color: 'var(--text-3)' }}>{fmt(h.p25)}~{fmt(h.p75)}</div>
      <div style={{ marginTop: 3 }}><ConfBadge level={h.confidence} /></div>
    </div>
  );
}

/**
 * 达成概率 Hero：全年达成概率大数字(过冲落定) + 弹性进度条(预测/目标) + 缺口提示。
 * 动效：Confidence Settle(数字冲过目标再弹回落定) + 进度条 cubic-bezier(0.16,1,0.3,1) 平滑落位，
 * 均为 transform/width 过渡，且受全局 prefers-reduced-motion 降级保护。
 */
function AchievementHero({ ind }) {
  const fy = ind.achievement?.full_year;
  const cq = ind.achievement?.current_quarter;
  const prob = Math.round(fy?.prob_pct ?? 0);
  const shown = useSettleNumber(prob, { duration: 1100 });
  const yearP50 = ind.horizons?.[3]?.p50 || 0;
  const fillPct = fy?.target > 0 ? Math.min(100, (yearP50 / fy.target) * 100) : 0;
  const [fill, setFill] = useState(0);
  useEffect(() => { const t = requestAnimationFrame(() => setFill(fillPct)); return () => cancelAnimationFrame(t); }, [fillPct]);
  if (!fy) return null;
  const color = probColor(prob);
  const gapText = fy.gap > 0 ? `按当前趋势全年预计缺口 ${fmt(fy.gap, ind.unit)}` : `按当前趋势全年预计富余 ${fmt(-fy.gap, ind.unit)}`;
  return (
    <div className="surface-card-secondary" style={{ padding: '16px 18px', height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-1)' }}><AimOutlined style={{ color, marginRight: 6 }} />{ind.name} · 全年目标达成概率</span>
        {cq && <span style={{ fontSize: 11, color: 'var(--text-3)' }}>本季 {Math.round(cq.prob_pct)}%</span>}
      </div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 6 }}>
        <span style={{ fontSize: 40, lineHeight: 1.05, fontWeight: 800, color, fontVariantNumeric: 'tabular-nums' }}>{shown}%</span>
        <span key={`${yearP50}|${fy.target}`} className="value-commit" style={{ fontSize: 12, color: 'var(--text-2)' }}>预测 {fmt(yearP50, ind.unit)} / 目标 {fmt(fy.target, ind.unit)}</span>
      </div>
      <div style={{ height: 8, background: 'var(--bg-muted)', borderRadius: 100, overflow: 'hidden', marginTop: 10 }}>
        <div style={{
          height: '100%', width: `${fill}%`, borderRadius: 100,
          background: `linear-gradient(90deg, ${color}99, ${color})`,
          transition: 'width .9s cubic-bezier(.16,1,.3,1)',
        }} />
      </div>
      <div style={{ fontSize: 11, color: fy.gap > 0 ? COLORS.error : COLORS.success, marginTop: 8, fontWeight: 600 }}>{gapText}</div>
    </div>
  );
}

/**
 * 四季度投影图（ECharts）：已完成季度实线、未来虚线、P25~P75 置信带(堆叠面积法)、目标 MarkLine。
 * 与 CPS 预测 Tab 的"实际→预测分叉图"视觉统一。
 */
function QuarterChart({ ind }) {
  const proj = ind.quarter_projection || [];
  const option = useMemo(() => {
    const quarters = proj.map((p) => p.quarter);
    const actualLine = proj.map((p) => (p.is_actual || p.is_current ? p.value : null));
    const forecastLine = proj.map((p, i) => (!p.is_actual ? p.value : (proj[i + 1] && !proj[i + 1].is_actual ? p.value : null)));
    const lower = proj.map((p) => (p.p25 != null ? p.p25 : p.value));
    const bandH = proj.map((p) => (p.p25 != null && p.p75 != null ? p.p75 - p.p25 : 0));
    const targets = proj.map((p) => p.target || null);
    return {
      animationDuration: 600,
      animationEasing: 'cubicOut',
      grid: { left: 8, right: 12, top: 28, bottom: 4, containLabel: true },
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const p = proj[params[0]?.dataIndex];
          if (!p) return '';
          const lines = [`<b>${p.quarter}</b>${p.is_actual ? ' · 实际' : p.is_current ? ' · 本季(收官预测)' : ' · 预测'}`, `值：${fmt(p.value, ind.unit)}`];
          if (p.p25 != null) lines.push(`区间：${fmt(p.p25)} ~ ${fmt(p.p75)}`);
          if (p.target > 0) lines.push(`目标：${fmt(p.target, ind.unit)}`);
          return lines.join('<br/>');
        },
      },
      legend: { top: 0, itemWidth: 14, itemHeight: 8, textStyle: { fontSize: 10, color: '#9CA3AF' }, data: ['实际', '预测', '季度目标'] },
      xAxis: { type: 'category', data: quarters, axisLine: { lineStyle: { color: '#E5E7EB' } }, axisLabel: { fontSize: 10, color: '#9CA3AF' }, axisTick: { show: false } },
      yAxis: { type: 'value', splitLine: { lineStyle: { color: 'rgba(229,231,235,.5)', type: 'dashed' } }, axisLabel: { fontSize: 10, color: '#9CA3AF', formatter: (v) => fmt(v) } },
      series: [
        // 置信带：透明下沿 + 堆叠差值面积
        { name: '_lower', type: 'line', data: lower, stack: 'band', symbol: 'none', lineStyle: { opacity: 0 }, silent: true, tooltip: { show: false } },
        { name: '_band', type: 'line', data: bandH, stack: 'band', symbol: 'none', lineStyle: { opacity: 0 }, silent: true, tooltip: { show: false }, areaStyle: { color: 'rgba(59,90,251,0.10)' } },
        { name: '实际', type: 'line', data: actualLine, symbol: 'circle', symbolSize: 7, itemStyle: { color: COLORS.primary }, lineStyle: { width: 2.5, color: COLORS.primary } },
        { name: '预测', type: 'line', data: forecastLine, symbol: 'circle', symbolSize: 6, itemStyle: { color: COLORS.warning }, lineStyle: { width: 2, type: 'dashed', color: COLORS.warning } },
        { name: '季度目标', type: 'line', data: targets, symbol: 'rect', symbolSize: 5, itemStyle: { color: COLORS.muted }, lineStyle: { width: 1, type: 'dotted', color: COLORS.muted } },
      ],
    };
  }, [proj, ind.unit]);
  if (!proj.length) return null;
  return <ReactEChartsCore echarts={echarts} option={option} style={{ height: 190 }} notMerge lazyUpdate />;
}

function IndicatorCard({ ind, index = 0 }) {
  const b = ind.basis || {};
  const att = b.attainment_pct;
  const behind = att != null && att < (b.time_progress_pct || 0);
  return (
    <Card size="small" className="fc-card" style={{ marginBottom: 12, '--stagger-index': index }} title={
      <span>{ind.name} <span style={{ fontSize: 11, color: 'var(--text-3)', fontWeight: 400 }}>{ind.unit}</span>
        {att != null && <Tag style={{ marginLeft: 8 }} color={behind ? 'error' : 'success'}>本季达成 {att}%{behind ? ' · 慢于进度' : ''}</Tag>}
      </span>
    } extra={<span style={{ fontSize: 11, color: 'var(--text-3)' }}>实际 {fmt(b.current_actual)} / 目标 {fmt(b.current_target)} · 用增速 {b.applied_growth_pct}%</span>}>
      <Row gutter={[12, 12]}>
        <Col xs={24} lg={10}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {ind.horizons.map(h => <HorizonChip key={h.key} h={h} unit={ind.unit} />)}
          </div>
        </Col>
        <Col xs={24} lg={14}>
          <QuarterChart ind={ind} />
        </Col>
      </Row>
    </Card>
  );
}

function ForecastPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [scenario, setScenario] = useState('neutral');
  const [growth, setGrowth] = useState(0);
  const [season, setSeason] = useState(100);
  const [event, setEvent] = useState(0);
  const firstLoad = useRef(true);

  // growth=0 时传 null：让后端回退到"历史季度环比"基准；滑杆只在用户主动调整时才覆盖
  const buildFactors = useCallback(() => ({ scenario, global_growth: growth === 0 ? null : growth, season_factor: season / 100, event_pct: event }), [scenario, growth, season, event]);

  const fetchForecast = useCallback(async () => {
    // 首屏用 Spin；因子调整时保留旧数据平滑过渡，避免整页闪烁
    if (firstLoad.current) setLoading(true);
    try {
      const res = await api.post('/dashboard/forecast', { factors: buildFactors() });
      if (res.code === 0) setData(res.data);
    } catch {
      message.error('获取经营预测失败');
    } finally {
      setLoading(false);
      firstLoad.current = false;
    }
  }, [buildFactors]);

  useEffect(() => { const t = setTimeout(() => fetchForecast(), 350); return () => clearTimeout(t); }, [fetchForecast]);

  const primary = useMemo(() => (data?.indicators || []).filter(i => PRIMARY.includes(i.name)), [data]);
  const others = useMemo(() => (data?.indicators || []).filter(i => !PRIMARY.includes(i.name)), [data]);
  const heroes = useMemo(() => primary.filter(i => i.achievement?.full_year), [primary]);

  return (
    <div className="app-page">
      <PageHeader title="经营预测" subtitle="自然季度口径（Q1–Q4）· 本季度流速 + 历史环比 + 可调因素 · 结合各部门产值分组" />

      <Card size="small" style={{ marginBottom: 16, background: 'var(--bg-muted)' }}
        title={<span><ThunderboltOutlined style={{ color: COLORS.warning, marginRight: 6 }} />影响因素
          <Tooltip title="预测基准 = 本季度收官(实际流速与目标按时间进度加权) + 历史季度环比。下面的因素叠加在基准之上，实时重算。"><InfoCircleOutlined style={{ color: 'var(--text-3)', marginLeft: 6 }} /></Tooltip>
        </span>}>
        <Row gutter={[20, 12]} align="middle">
          <Col xs={24} md={6}>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>情景</div>
            <Segmented options={SCENARIOS} value={scenario} onChange={setScenario} block />
            <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 4 }}>乐观/保守 = 增速 ±10%</div>
          </Col>
          <Col xs={24} md={6}>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>季度环比增速：<b>{growth > 0 ? '+' : ''}{growth}%</b></div>
            <Slider min={-50} max={100} step={5} value={growth} onChange={setGrowth} marks={{ '-50': '-50%', 0: '0', 100: '+100%' }} />
          </Col>
          <Col xs={24} md={6}>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>季节系数：<b>{(season / 100).toFixed(2)}×</b></div>
            <Slider min={50} max={150} step={5} value={season} onChange={setSeason} marks={{ 50: '0.5', 100: '1.0', 150: '1.5' }} />
          </Col>
          <Col xs={24} md={6}>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginBottom: 6 }}>事件加成：<b>{event > 0 ? '+' : ''}{event}%</b>
              <Tooltip title="已知的大促/政策/新渠道等一次性加成或拖累，叠加到未来季度。"><InfoCircleOutlined style={{ color: 'var(--text-3)', marginLeft: 4 }} /></Tooltip>
            </div>
            <Slider min={-50} max={50} step={5} value={event} onChange={setEvent} marks={{ '-50': '-50%', 0: '0', 50: '+50%' }} />
          </Col>
        </Row>
      </Card>

      <Spin spinning={loading}>
        {!data ? <Empty description="暂无预测数据" /> : (
          <>
            <div style={{ marginBottom: 12, fontSize: 12, color: 'var(--text-2)', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <Tag color="blue">锚点 {data.as_of}</Tag>
              <span>本季 {data.current_quarter} · 时间进度 {data.quarter_time_progress_pct}%</span>
              <span>· 年度时间进度 {data.year_time_progress_pct}%</span>
            </div>

            {/* 目标达成概率 Hero */}
            {heroes.length > 0 && (
              <Row gutter={[12, 12]} style={{ marginBottom: 12 }}>
                {heroes.map(ind => <Col xs={24} md={24 / Math.min(heroes.length, 2)} key={ind.name}><AchievementHero ind={ind} /></Col>)}
              </Row>
            )}

            {primary.map((ind, i) => <IndicatorCard key={ind.name} ind={ind} index={i} />)}

            {/* 各部门产值预测（分组） */}
            {(data.dept_groups || []).length > 0 && (
              <PanelCard title={<span><ApartmentOutlined style={{ color: COLORS.primary, marginRight: 6 }} />各部门产值预测</span>}
                subtitle="各部门 KPI 即该组产值（项目滚动进部门 KPI）· 按本年度合计排序" style={{ marginBottom: 12 }}>
                <Row gutter={[12, 12]}>
                  {data.dept_groups.map((g, gi) => (
                    <Col xs={24} sm={12} lg={8} key={g.dept_id}>
                      <div className="surface-card-secondary list-item-enter" style={{ padding: 14, height: '100%', '--stagger-index': gi }}>
                        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8, color: 'var(--text-1)' }}>{g.dept_name}</div>
                        {g.indicators.map(ind => (
                          <div key={ind.name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', borderTop: '1px dashed var(--border-soft)' }}>
                            <span style={{ fontSize: 12, color: 'var(--text-2)' }}>{ind.name}</span>
                            <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-1)' }}>{fmt(ind.full_year, ind.unit)}</span>
                              <ConfBadge level={ind.confidence} />
                            </span>
                          </div>
                        ))}
                      </div>
                    </Col>
                  ))}
                </Row>
              </PanelCard>
            )}

            {others.length > 0 && (
              <Collapse ghost items={[{ key: 'others', label: <span>其他指标预测 <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{others.length}</span></span>, children: others.map(ind => <IndicatorCard key={ind.name} ind={ind} />) }]} />
            )}

            {data.cps_linkage && (
              <PanelCard title={<span><RiseOutlined style={{ color: COLORS.success, marginRight: 6 }} />CPS 业务联动</span>}
                subtitle={`有真实日流速(锚点 ${data.cps_linkage.as_of}) · 续费日均 ¥${fmt(data.cps_linkage.renewal_daily)}/新签日均 ¥${fmt(data.cps_linkage.newsign_daily)}`} style={{ marginTop: 12 }}>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  {data.cps_linkage.horizons.map(h => (
                    <div key={h.key} className="fc-chip" style={{ flex: 1, minWidth: 130, padding: '8px 10px', background: 'var(--bg-muted)', borderRadius: 8 }}>
                      <div style={{ fontSize: 11, color: 'var(--text-2)' }}>{h.label}</div>
                      <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-1)', marginTop: 2 }}>¥{fmt(h.p50)}</div>
                      <ConfBadge level={h.confidence} />
                    </div>
                  ))}
                </div>
              </PanelCard>
            )}

            <div style={{ marginTop: 10, fontSize: 11, color: 'var(--text-3)' }}>
              * KPI 为季度快照口径：本季已过 {data.quarter_time_progress_pct}%，置信较高；越靠后的季度越依赖外推与因素假设，请按"情景参考"看待。达成概率基于预测区间的正态近似，仅供决策参考。
            </div>
          </>
        )}
      </Spin>
    </div>
  );
}

export default ForecastPage;
