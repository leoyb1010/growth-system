import SurfaceModal from '../ui/SurfaceModal';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Row, Col, Card, DatePicker, Select, Spin, Empty, Button, Modal, message } from 'antd';

import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { asoApi, asoBus } from '../../services/asoService';
import DeltaPill from '../ui/DeltaPill';
import SectionHeader from '../ui/SectionHeader';
import Sparkline from '../ui/Sparkline';
import dayjs from 'dayjs';
import { lazyPalette, resolveChartColors } from '../../theme/chartColor';
import MetricBand from '../ui/MetricBand';
import RankBuckets from '../ui/RankBuckets';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';

echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

const COLORS = lazyPalette({
  // 按语义取色（不是按原来的色相）：达成=红、风险=绿、临期=浅绿、中性=石墨
  primary: 'up',
  success: 'up',
  warning: 'downSoft',
  error: 'down',
  cyan: 'graphite',
  purple: 'graphite',
  muted: 'faint',
});

const fmtMoney = (value) => {
  const n = Number(value || 0);
  if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return n.toFixed(0);
};

// 后端可能还没吐这几个新字段（率是 0~1 小数或 null）。
// 有值才算，拿不到一律给 null —— MetricBand 会画「—」，别把「没算出来」写成 0%。
const hasNum = (v) => v != null && Number.isFinite(Number(v));
const toPct = (v) => (hasNum(v) ? Number(v) * 100 : null);
const fmtPct = (v) => (hasNum(v) ? `${(Number(v) * 100).toFixed(1)}%` : '—');
// 月度总量级能到六七位数，紧凑格里放原数会被裁掉尾巴，沿用本页 fmtMoney 的「万」进位
const fmtCount = (v) => {
  if (!hasNum(v)) return '—';
  const n = Number(v);
  if (Math.abs(n) >= 10000) return `${(n / 10000).toFixed(1)}万`;
  return n.toLocaleString('zh-CN', { maximumFractionDigits: Math.abs(n) >= 100 ? 0 : 1 });
};

// 走势序列：整列缺数就返回空数组。画一条平线等于编造「持平」，宁可留白。
const seriesOf = (rows, key) => {
  const pts = (rows || []).map((r) => Number(r?.[key])).filter((n) => Number.isFinite(n));
  return pts.length >= 2 ? pts : [];
};

function AsoKpiCard({ label, value, suffix, delta, inverse, color, icon, sparkline, hint }) {
  return (
    <div className="surface-card-secondary" style={{ position: 'relative', overflow: 'hidden', padding: 20, height: '100%' }}>
      <div style={{ position: 'absolute', top: 0, right: 0, width: 58, height: 4, background: color }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', fontWeight: 600, marginBottom: 8 }}>{label}</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ fontSize: 'var(--fs-1)', lineHeight: 1, fontWeight: 700, color: 'var(--ink)' }}>{value}</span>
            {suffix ? <span style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>{suffix}</span> : null}
          </div>
        </div>
        <div style={{ width: 36, height: 36, borderRadius: 0, background: `${color}14`, color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {icon}
        </div>
      </div>
      <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, minHeight: 22 }}>
        {delta !== undefined ? <DeltaPill value={delta} inverse={inverse} size="sm" /> : <span style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>暂无对比</span>}
        {hint ? <span style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>{hint}</span> : null}
      </div>
      {sparkline?.length ? <div style={{ marginTop: 12 }}><Sparkline data={sparkline} color={color} height={36} tooltipName={label} /></div> : null}
    </div>
  );
}

function KeywordChangeBlock({ changes }) {
  if (changes?.has_data === false) return <div role="status" style={{ marginTop: 12, color: 'var(--faint)' }}>{changes.reason || '关键词排名观测不足，暂不判断到榜或掉榜'}</div>;
  const newT1 = changes?.new_t1 || [];
  const newT3 = changes?.new_t3 || [];
  const lostT3 = changes?.lost_t3 || [];
  if (!newT1.length && !newT3.length && !lostT3.length) return changes?.partial ? <div role="status" style={{ marginTop: 12, color: 'var(--faint)' }}>{changes.reason}</div> : null;

  return (
    <Card size="small" title="关键词变化" style={{ marginTop: 12 }} className="ui-card">
      {changes?.partial && <div style={{ color: 'var(--faint)', marginBottom: 8 }}>{changes.reason}</div>}
      <Row gutter={[16, 12]}>
        <Col xs={24} md={8}>
          <div style={{ fontSize: 'var(--fs-4)', fontWeight: 700, color: 'var(--up)', marginBottom: 8 }}>新到 T1（{newT1.length}）</div>
          <div className="kw-wrap">{newT1.map(word => <span className="kw kw-up" key={word}>{word}</span>)}</div>
          {!newT1.length && <span style={{ color: 'var(--faint)', fontSize: 'var(--fs-5)' }}>暂无</span>}
        </Col>
        <Col xs={24} md={8}>
          <div style={{ fontSize: 'var(--fs-4)', fontWeight: 700, color: 'var(--upSoftText)', marginBottom: 8 }}>新到 T3（{newT3.length}）</div>
          <div className="kw-wrap">{newT3.map(word => <span className="kw kw-upSoft" key={word}>{word}</span>)}</div>
          {!newT3.length && <span style={{ color: 'var(--faint)', fontSize: 'var(--fs-5)' }}>暂无</span>}
        </Col>
        <Col xs={24} md={8}>
          <div style={{ fontSize: 'var(--fs-4)', fontWeight: 700, color: 'var(--down)', marginBottom: 8 }}>掉出 T3（{lostT3.length}）</div>
          <div className="kw-wrap">{lostT3.map(word => <span className="kw kw-down" key={word}>{word}</span>)}</div>
          {!lostT3.length && <span style={{ color: 'var(--faint)', fontSize: 'var(--fs-5)' }}>暂无</span>}
        </Col>
      </Row>
    </Card>
  );
}

function AsoDashboardTab() {
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);
  const [selectedDate, setSelectedDate] = useState(dayjs());
  const [products, setProducts] = useState([]);
  const [selProducts, setSelProducts] = useState(undefined);
  const [trendData, setTrendData] = useState(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiInsight, setAiInsight] = useState(null);
  const [aiVisible, setAiVisible] = useState(false);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    const loadProducts = () => asoApi.getProducts().then(res => { if (res.code === 0) setProducts(res.data || []); })
      .catch((error) => notifyFetchError(error, '加载产品失败'));
    loadProducts();
    const off = asoBus.on((event) => { if (event === 'products:changed') loadProducts(); });
    return off;
  }, []);

  // 2026-08-29 审计 FE-N1：快速切日期/产品时旧响应可能后到，只认最后一次请求
  const reqSeq = useRef(0);

  const fetchDashboard = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setLoadError('');
    try {
      const params = {
        date: selectedDate.format('YYYY-MM-DD'),
        compare_date: selectedDate.subtract(1, 'day').format('YYYY-MM-DD'),
      };
      if (selProducts) params.product_ids = selProducts;
      const res = await asoApi.getDashboard(params);
      if (seq !== reqSeq.current) return;
      if (res.code === 0) setData(res.data);
    } catch (error) {
      if (seq !== reqSeq.current) return;
      setData(null);
      setLoadError(notifyFetchError(error, '加载 ASO 看板失败'));
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [selectedDate, selProducts]);

  useEffect(() => { fetchDashboard(); }, [fetchDashboard]);
  useEffect(() => { const off = asoBus.on(() => { fetchDashboard(); }); return off; }, [fetchDashboard]);
  // 卸载即作废在途请求，防卸载后 setState
  useEffect(() => () => { reqSeq.current += 1; }, []);

  useEffect(() => {
    // 2026-08-29 审计 FE-N1：切日期/产品或卸载后，旧的趋势响应不许再写入
    let alive = true;
    async function fetchTrend() {
      try {
        const params = {
          start_date: selectedDate.subtract(6, 'day').format('YYYY-MM-DD'),
          end_date: selectedDate.format('YYYY-MM-DD'),
        };
        if (selProducts) params.product_ids = selProducts;
        const res = await asoApi.getDashboard(params);
        if (!alive) return;
        if (res.code === 0) setTrendData(res.data);
      } catch (error) {
        if (!alive) return;
        setTrendData(null);
        notifyFetchError(error, '加载 ASO 趋势失败');
      }
    }
    fetchTrend();
    return () => { alive = false; };
  }, [selectedDate, selProducts]);

  const current = data?.current || {};
  const delta = data?.delta || {};
  const rangeTrend = useMemo(() => trendData?.trend || [], [trendData]);
  const keywordChanges = trendData?.end_date === selectedDate.format('YYYY-MM-DD') ? trendData.keyword_changes : {};
  const noDataToday = !(current.has_keyword_data ?? current.has_data);
  // 月度维度：老后端 / 无数据时整块不渲染，不能因为少个字段就白屏
  const monthly = data?.monthly || null;

  const monthlyCells = useMemo(() => {
    if (!monthly) return [];
    const n = (k, label, full, unit) => ({ k, label, full, text: fmtCount(monthly[k]), unit: hasNum(monthly[k]) ? unit : '' });
    const p = (k, label, full) => ({ k, label, full, text: fmtPct(monthly[k]), unit: '' });
    return [
      n('new_keywords', '新增词数', '本月新增词数', '词'),
      n('new_kw_t3_count', '新增词到榜 T3', '新增词到榜 T3 词数', '词'),
      p('new_kw_t3_rate', '新增词 T3 到榜率', '月度新增词 T3 到榜率'),
      n('new_kw_t1_count', '新增词到榜 T1', '新增词到榜 T1 词数', '词'),
      p('new_kw_t1_rate', '新增词 T1 到榜率', '月度新增词 T1 到榜率'),
      n('opt_days', '优化天数', '本月优化天数', '天'),
      n('total_volume', '总量级', '月度总量级数', ''),
      n('avg_volume', '平均量级', '本月平均量级数', ''),
    ];
  }, [monthly]);

  // 今天还没导日报是常态（日报一般次日上传）。首次打开若今天为空，自动跳到最近有数据的一天，
  // 并说明"已切到 X 日"，而不是让用户每天先看一整页空态。只自动跳一次，用户手选日期后不再干预。
  const [autoJumped, setAutoJumped] = useState(false);
  const [jumpedFrom, setJumpedFrom] = useState(null);
  useEffect(() => {
    // 必须等看板与趋势两份数据都到齐再判断，否则首帧 rangeTrend 还是空的就把 autoJumped 置真了
    if (autoJumped || loading || data?.selected_date !== selectedDate.format('YYYY-MM-DD') || trendData?.end_date !== selectedDate.format('YYYY-MM-DD')) return;
    if (!noDataToday) { setAutoJumped(true); return; }
    const withData = [...rangeTrend].reverse().find((x) => x.has_keyword_data || (x.optimized_keywords || 0) > 0);
    if (withData && withData.date && dayjs(withData.date).isBefore(selectedDate, 'day')) {
      setJumpedFrom(selectedDate.format('MM-DD'));
      setSelectedDate(dayjs(withData.date));
    }
    setAutoJumped(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, noDataToday, rangeTrend, data, trendData]);

  const trendOption = useMemo(() => {
    if (!rangeTrend.length) return null;
    return {
      tooltip: { trigger: 'axis' },
      legend: { bottom: 0, data: ['T3 到榜', '总量级'], textStyle: { color: 'var(--dim)' } },
      color: [COLORS.success, COLORS.primary],
      grid: { left: 52, right: 40, top: 20, bottom: 48 },
      xAxis: { type: 'category', data: rangeTrend.map(item => String(item.date).slice(5)), axisLabel: { fontSize: 11.5, color: COLORS.muted } },
      yAxis: { type: 'value', name: '词数/量级', splitLine: { lineStyle: { type: 'dashed', color: 'var(--line)' } }, axisLabel: { color: COLORS.muted } },
      series: [
        { name: 'T3 到榜', type: 'bar', data: rangeTrend.map(item => item.t3_keywords), barWidth: 16, itemStyle: { color: COLORS.success } },
        { name: '总量级', type: 'line', data: rangeTrend.map(item => item.total_volume), smooth: true, symbol: 'circle', symbolSize: 6, lineStyle: { width: 2.4, color: COLORS.primary } },
      ],
    };
  }, [rangeTrend]);

  const openAiInsight = async () => {
    setAiLoading(true);
    try {
      const payload = {
        date: selectedDate.format('YYYY-MM-DD'),
        compare_date: selectedDate.subtract(1, 'day').format('YYYY-MM-DD'),
      };
      if (selProducts) payload.product_ids = selProducts;
      const res = await asoApi.dailyInsight(payload);
      if (res.code === 0) {
        setAiInsight(res.data);
        setAiVisible(true);
      } else {
        message.error(res.message || 'ASO AI 洞察失败');
      }
    } catch (err) {
      notifyFetchError(err, 'ASO AI 洞察失败');
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <Spin spinning={loading}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingBottom: 12, marginBottom: 16, borderBottom: '1px solid var(--line)' }}>
        <DatePicker value={selectedDate} onChange={v => { setAutoJumped(true); setJumpedFrom(null); setSelectedDate(v || dayjs()); }} allowClear={false} size="small"  className="ui-field"/>
        <span style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }}>vs {selectedDate.subtract(1, 'day').format('YYYY-MM-DD')}</span>
        {jumpedFrom && <span style={{ fontSize: 'var(--fs-5)', color: 'var(--downSoftText)' }}>{jumpedFrom} 尚无日报，已切到最近有数据的 {selectedDate.format('MM-DD')}</span>}
        <Select placeholder="产品" allowClear value={selProducts} onChange={setSelProducts} style={{ minWidth: 180 }} className="ui-field">
          {products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}
        </Select>
        <Button size="small" icon={<LedgerIcon name="agent" />} loading={aiLoading} onClick={openAiInsight} className="ui-control">AI ASO洞察</Button>
      </div>

      {loadError && !loading ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${loadError}。这不是“没有数据”，请重试。`} style={{ padding: 40 }}>
          <Button onClick={fetchDashboard} className="ui-control">重新加载</Button>
        </Empty>
      ) : noDataToday && !loading ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${selectedDate.format('YYYY-MM-DD')} 暂无日报数据，请先导入日报`} style={{ padding: 40 }}>
          <span style={{ color: 'var(--faint)', fontSize: 'var(--fs-4)' }}>前往「日报导入」Tab 上传当日 ASO 关键词数据</span>
        </Empty>
      ) : (
        <>
          {/* 指标格（方案 §4.8）：优化关键词 / 到榜 T3 与 T3 率 / 到榜 T1 与 T1 率 / 总量级 / 消耗。
              dense 网格按 auto-fit 自适应换行，格数变多也不横向溢出。
              排名类（总榜/分类榜）是"越小越好"，不放进带完成率语义的指标带，单独在下方给出。 */}
          <MetricBand dense items={[
            { key: 'kw', label: '优化关键词', value: current.optimized_keywords || 0, unit: '词',
              delta: delta.optimized_keywords ?? null, deltaUnit: '词', tone: 'upSoft',
              series: rangeTrend.map((x) => x.total_volume), hint: '较前一日' },
            { key: 't3', label: '到榜 T3', value: current.t3_keywords || 0, unit: '词',
              delta: delta.t3_keywords ?? null, deltaUnit: '词', tone: 'up',
              series: rangeTrend.map((x) => x.t3_keywords), hint: '较前一日' },
            { key: 't3r', label: '到榜 T3 率', value: toPct(current.t3_rate), unit: hasNum(current.t3_rate) ? '%' : '',
              delta: toPct(delta.t3_rate), deltaUnit: '%', tone: 'up',
              series: seriesOf(rangeTrend, 't3_rate').map((v) => v * 100),
              hint: hasNum(delta.t3_rate) ? '较前一日' : '' },
            { key: 't1', label: '到榜 T1', value: hasNum(current.t1_keywords) ? current.t1_keywords : null, unit: '词',
              delta: delta.t1_keywords ?? null, deltaUnit: '词', tone: 'up',
              series: seriesOf(rangeTrend, 't1_keywords'), hint: '较前一日' },
            { key: 't1r', label: '到榜 T1 率', value: toPct(current.t1_rate), unit: hasNum(current.t1_rate) ? '%' : '',
              delta: toPct(delta.t1_rate), deltaUnit: '%', tone: 'up',
              series: seriesOf(rangeTrend, 't1_rate').map((v) => v * 100),
              hint: hasNum(delta.t1_rate) ? '较前一日' : '' },
            { key: 'vol', label: '总量级', value: current.total_volume ?? null, unit: '',
              delta: delta.total_volume ?? null, tone: 'upSoft',
              series: rangeTrend.map((x) => x.total_volume), hint: '较前一日' },
            { key: 'cost', label: '消耗金额', value: current.total_cost != null ? current.total_cost : null, unit: '元',
              delta: delta.total_cost ?? null, deltaUnit: '元', tone: 'upSoft', hint: '较前一日' },
          ]} />
          <div className="aso-ranks">
            {current.overall_rank != null && <span>总榜 <b>#{current.overall_rank}</b></span>}
            {current.category_rank != null && <span>分类榜 <b>#{current.category_rank}</b></span>}
            {current.overall_rank == null && current.category_rank == null && <span style={{ color: 'var(--faint)' }}>本日未记录总榜 / 分类榜排名</span>}
            <em>排名越小越好，不参与上方完成率着色</em>
          </div>

          {/* 月度维度：八个数走紧凑横带（与 /today、/users 同款 stat-strip），
              不摊成八张大卡 —— 同尺寸卡片堆叠会把「这是一组汇总数」读成八件事。
              后端缺 monthly 时整块不渲染。 */}
          {monthly ? (
            <>
              <div className="section-title">
                月度维度
                {monthly.month ? <span className="section-title-sub">{monthly.month}</span> : null}
              </div>
              <div className="stat-strip l1">
                {monthlyCells.map((c) => (
                  <div className="stat-cell" key={c.k}>
                    <span className="stat-label" title={c.full}>{c.label}</span>
                    <span className="stat-n">{c.text}</span>
                    {c.unit ? <span className="stat-unit">{c.unit}</span> : null}
                  </div>
                ))}
              </div>
            </>
          ) : null}

          <div className="dash-split" style={{ marginTop: 14 }}>
            <RankBuckets data={data?.rank_buckets} />
            {trendOption ? (
              <div style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
                <div className="rb-title">近 7 天趋势<em>T3 到榜词数 · 总量级</em></div>
                <ReactEChartsCore echarts={echarts} option={resolveChartColors(trendOption)} style={{ height: 200 }} notMerge />
              </div>
            ) : <div />}
          </div>

          <KeywordChangeBlock changes={keywordChanges} />
        </>
      )}

      <SurfaceModal title="ASO AI 洞察" open={aiVisible} onCancel={() => setAiVisible(false)} footer={<Button type="primary" onClick={() => setAiVisible(false)} className="ui-control">关闭</Button>} width={760}>
        <div style={{ fontWeight: 700, fontSize: 'var(--fs-3)', marginBottom: 8 }}>{aiInsight?.headline || '暂无结论'}</div>
        {aiInsight?.summary && <p style={{ color: 'var(--dim)' }}>{aiInsight.summary}</p>}
        {(aiInsight?.key_findings || []).length > 0 && <Card size="small" title="关键发现" style={{ marginBottom: 12 }} className="ui-card">{aiInsight.key_findings.map((f, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {f.metric || f.type}：{f.detail}</div>)}</Card>}
        {(aiInsight?.keyword_focus || []).length > 0 && <Card size="small" title="关键词关注" style={{ marginBottom: 12 }} className="ui-card">{aiInsight.keyword_focus.map((k, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {k.keyword}：{k.suggestion}</div>)}</Card>}
        {(aiInsight?.actions || []).length > 0 && <Card size="small" title="建议动作" className="ui-card">{aiInsight.actions.map((a, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {a.owner || ''} {a.action}：{a.expected_effect || ''}</div>)}</Card>}
      </SurfaceModal>
    </Spin>
  );
}

export default AsoDashboardTab;
