import SurfaceModal from '../ui/SurfaceModal';
import { Link } from 'react-router-dom';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Row, Col, Card, DatePicker, Select, Spin, Empty, Segmented, Tag, Tooltip, Button, Modal, message } from 'antd';

import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent, MarkLineComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { cpsApi, cpsBus } from '../../services/cpsService';
import DeltaPill from '../ui/DeltaPill';
import SectionHeader from '../ui/SectionHeader';
import Sparkline from '../ui/Sparkline';
import dayjs from 'dayjs';
import { lazyPalette, resolveChartColors } from '../../theme/chartColor';
import MetricBand from '../ui/MetricBand';
import LedgerIcon from '../ui/LedgerIcon';
import PageSkeleton from '../ui/PageSkeleton';
import { notifyFetchError } from '../../utils/constants';

echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, CanvasRenderer]);

// 图表在 canvas 上绘制，拿不到 CSS 变量：这里存令牌名，组件内用 useChartTokens 解析成具体色值。
const COLORS = lazyPalette({
  // 按语义取色（不是按原来的色相）：达成=红、风险=绿、临期=浅绿、中性=石墨
  primary: 'up',
  success: 'up',
  warning: 'downSoft',
  error: 'down',
  cyan: 'graphite',
  purple: 'graphite',
  soft: 'upSoft',
  muted: 'faint',
});

const QUICK_RANGES = [
  { label: '今日', value: 'today', range: () => [dayjs(), dayjs()], granularity: 'day' },
  { label: '本周', value: 'this_week', range: () => [dayjs().startOf('week'), dayjs()], granularity: 'day' },
  { label: '近7天', value: '7d', range: () => [dayjs().subtract(6, 'day'), dayjs()], granularity: 'day' },
  { label: '本月', value: 'this_month', range: () => [dayjs().startOf('month'), dayjs()], granularity: 'day' },
  { label: '近30天', value: '30d', range: () => [dayjs().subtract(29, 'day'), dayjs()], granularity: 'day' },
];

// 全页统一：金额一律"X 万元"（≥1 万）或"X 元"，笔数一律"N 笔"。此前混着 ¥、万、无单位三种写法
const fmtMoney = (value) => {
  const number = Number(value || 0);
  if (Math.abs(number) >= 10000) return `${(number / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万元`;
  return `${number.toLocaleString('zh-CN', { maximumFractionDigits: 0 })} 元`;
};
const fmtCount = (value) => `${Number(value || 0).toLocaleString('zh-CN')} 笔`;

function TopChannelsCard({ channels }) {
  if (!channels?.length) return null;
  const maxAmount = Math.max(...channels.map((ch) => Number(ch.amount) || 0), 1);
  const shown = Math.min(channels.length, 5);
  return (
    <div className="rank">
      {/* 标题按实际条数写：只有 3 个渠道时写「前 5」会让人以为漏了两行（2026-09-23） */}
      <div className="rank-title">{channels.length > 5 ? `渠道前 ${shown}` : `全部 ${shown} 个渠道`} · 本期实收<em>单位：万元</em></div>
      {channels.slice(0, 5).map((ch, idx) => {
        const pct = Math.min((Number(ch.amount || 0) / maxAmount) * 100, 100);
        const d = ch.amount_delta_pct;
        return (
          <div className="rank-row" key={ch.channel_id || idx}>
            <span className="rank-idx">{idx + 1}</span>
            <span className="rank-name" title={ch.channel_name}>{ch.channel_name}</span>
            <span className="rank-track"><i style={{ width: `${pct}%`, background: idx === 0 ? 'var(--up)' : idx === 1 ? 'var(--upSoft)' : 'var(--mute)' }} /></span>
            <span className="rank-val">{((Number(ch.amount) || 0) / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 0 })}</span>
            <span className="rank-delta" style={{ color: d == null ? 'var(--faint)' : d >= 0 ? 'var(--up)' : 'var(--down)' }}>
              {d == null ? '—' : `${d >= 0 ? '+' : ''}${(d * 100).toFixed(1)}%`}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function CpsDashboardTab({ channelId }) {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [openAlerts, setOpenAlerts] = useState([]);
  useEffect(() => {
    let alive = true;
    const load = () => cpsApi.getAlerts({ status: 'open', limit: 100 })
      .then((res) => {
        if (!alive || res.code !== 0) return;
        const list = Array.isArray(res.data) ? res.data : (res.data?.list || res.data?.rows || []);
        setOpenAlerts(list);
      })
      .catch(() => { /* 预警拉不到不影响看板主流程 */ });
    load();
    // 确认预警后回到看板，计数要跟着降：Tabs 不销毁非活动页签，只靠挂载时取一次不够（复审 R3）
    const off = cpsBus.on((event) => { if (event === 'alerts:changed' || event === 'metrics:changed') load(); });
    return () => { alive = false; off(); };
  }, []);

  const [range, setRange] = useState([dayjs().subtract(6, 'day'), dayjs()]);
  const [activeRange, setActiveRange] = useState('7d');
  const [granularity, setGranularity] = useState('day');
  const [channels, setChannels] = useState([]);
  const [products, setProducts] = useState([]);
  const [selChannels, setSelChannels] = useState(channelId ? [channelId] : []);
  const [selProducts, setSelProducts] = useState([]);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiInsight, setAiInsight] = useState(null);
  const [aiVisible, setAiVisible] = useState(false);

  useEffect(() => {
    cpsApi.getChannels().then(res => { if (res.code === 0) setChannels(res.data || []); }).catch(() => {});
    cpsApi.getProducts().then(res => { if (res.code === 0) setProducts(res.data || []); }).catch(() => {});
  }, []);

  // 2026-08-29 审计 FE-N1：快速切粒度/日期/渠道时旧响应可能后到，只认最后一次请求
  const reqSeq = useRef(0);

  const fetchDashboard = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setLoadError('');
    try {
      const params = { granularity };
      if (range?.[0] && range?.[1]) {
        params.start_date = range[0].format('YYYY-MM-DD');
        params.end_date = range[1].format('YYYY-MM-DD');
      }
      if (selChannels.length) params.channel_ids = selChannels.join(',');
      if (selProducts.length) params.product_ids = selProducts.join(',');
      const res = await cpsApi.getDashboard(params);
      if (seq !== reqSeq.current) return;
      if (res.code === 0) setData(res.data);
    } catch (error) {
      if (seq !== reqSeq.current) return;
      setData(null);
      setLoadError(notifyFetchError(error, '加载 CPS 看板失败'));
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [granularity, range, selChannels, selProducts]);

  useEffect(() => { fetchDashboard(); }, [fetchDashboard]);
  // 卸载即作废在途请求，防卸载后 setState
  useEffect(() => () => { reqSeq.current += 1; }, []);
  useEffect(() => { const off = cpsBus.on(() => { fetchDashboard(); }); return off; }, [fetchDashboard]);

  const openAiInsight = async () => {
    setAiLoading(true);
    try {
      const payload = {
        start_date: range?.[0]?.format('YYYY-MM-DD'),
        end_date: range?.[1]?.format('YYYY-MM-DD'),
        granularity,
      };
      if (selChannels.length) payload.channel_ids = selChannels.join(',');
      if (selProducts.length) payload.product_ids = selProducts.join(',');
      const res = await cpsApi.periodAnalysis(payload);
      if (res.code === 0) {
        setAiInsight(res.data);
        setAiVisible(true);
      } else {
        message.error(res.message || 'CPS AI 分析失败');
      }
    } catch (err) {
      notifyFetchError(err, 'CPS AI 分析失败');
    } finally {
      setAiLoading(false);
    }
  };

  const handleQuickRange = (value) => {
    setActiveRange(value);
    const item = QUICK_RANGES.find(r => r.value === value);
    if (!item) return;
    setRange(item.range());
    setGranularity(item.granularity);
  };

  const period = data?.period || {};
  const yearly = data?.yearly || {};
  const quarterly = data?.quarterly || {};
  const daily = data?.daily || {};
  const trend = useMemo(() => data?.trend || [], [data]);

  const trendOption = useMemo(() => {
    if (!trend.length) return null;
    const dates = trend.map(item => granularity === 'day' ? String(item.date).slice(5) : item.date);
    return {
      // tooltip 必须与轴同量纲:数据是元、轴标签 /10000 显示万,默认 tooltip 会吐出
      // 「实际收入(万元) 256,821.63」这种数量级错位(2026-08-22 设计审计 Top5)。
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', label: { show: false } },
        formatter: (params) => {
          const lines = [params[0]?.axisValueLabel || ''];
          for (const it of params) {
            const v = it.seriesName.includes('万元')
              ? `${(Number(it.value || 0) / 10000).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万元`
              : `${Number(it.value || 0).toLocaleString('zh-CN')} 笔`;
            lines.push(`${it.marker}${it.seriesName.replace(/（.*?）/, '')}  ${v}`);
          }
          return lines.join('<br/>');
        },
      },
      // 图例颜色必须跟折线一致，否则 ECharts 会给图例套默认调色板（蓝/绿/黄/红）
      legend: { bottom: 0, data: ['实际收入（万元）', '新签（笔）', '续费（笔）', '退款（笔·不含售后）'], textStyle: { color: 'var(--dim)' } },
      color: [COLORS.primary, COLORS.primary, COLORS.soft, COLORS.error],
      grid: { left: 58, right: 58, top: 36, bottom: 50 },
      xAxis: { type: 'category', data: dates, axisLabel: { fontSize: 11.5, color: COLORS.muted, rotate: dates.length > 15 ? 30 : 0 } },
      yAxis: [
        {
          type: 'value',
          name: '金额 / 万元',
          axisLabel: { color: COLORS.muted, formatter: value => (value / 10000).toFixed(0) },
          splitLine: { lineStyle: { type: 'dashed', color: 'var(--line)' } },
        },
        { type: 'value', name: '笔数 / 笔', axisLabel: { color: COLORS.muted }, splitLine: { show: false } },
      ],
      series: [
        {
          name: '实际收入（万元）', z: 10,
          type: 'line',
          yAxisIndex: 0,
          data: trend.map(item => item.amount),
          smooth: true,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2.5, color: COLORS.primary },
          // 不再铺面积：下面有笔数柱，面积一铺就糊成一片，线本身已经够看
        },
        // 笔数用堆叠柱、金额用线：靠"形状"区分系列，不再靠三种深浅红加一根黑线。
        // 新签深红实心、续费浅红，同一根柱一眼看出新签/续费占比；退款单独一根细柱（风险绿）
        { name: '新签（笔）', type: 'bar', yAxisIndex: 1, stack: 'cnt', barMaxWidth: 22, data: trend.map(item => item.new_sign), itemStyle: { color: COLORS.primary } },
        { name: '续费（笔）', type: 'bar', yAxisIndex: 1, stack: 'cnt', barMaxWidth: 22, data: trend.map(item => item.renewal), itemStyle: { color: COLORS.soft } },
        { name: '退款（笔·不含售后）', type: 'bar', yAxisIndex: 1, barMaxWidth: 10, barGap: '30%', data: trend.map(item => item.refund), itemStyle: { color: COLORS.error } },
      ],
    };
  }, [trend, granularity]);

  if (!data && loading) return <PageSkeleton variant="dashboard" />;
  if (!data && loadError) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${loadError}。这不是“没有数据”，请重试。`}><Button onClick={fetchDashboard} className="ui-control">重新加载</Button></Empty>;
  if (!data) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前筛选范围没有 CPS 数据。请调整日期/渠道，或先完成日报录入。" />;

  const dod = data?.day_over_day || null;
  const refundCount = (Number(period.new_refund) || 0) + (Number(period.renewal_refund) || 0);
  const quarterlyRefundCount = (Number(quarterly.new_refund) || 0) + (Number(quarterly.renewal_refund) || 0);

  return (
    <Spin spinning={loading}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingBottom: 12, marginBottom: 16, borderBottom: '1px solid var(--line)' }}>
        <Segmented options={QUICK_RANGES.map(item => ({ label: item.label, value: item.value }))} value={activeRange} onChange={handleQuickRange}  className="ui-field"/>
        <DatePicker.RangePicker
          value={range}
          onChange={value => { setRange(value || []); setActiveRange('custom'); }}
          allowClear={false}
          placeholder={['开始', '结束']}
          size="small"
         className="ui-field"/>
        {!channelId && (
          <Select mode="multiple" placeholder="渠道(全部)" allowClear value={selChannels} onChange={setSelChannels} style={{ minWidth: 170 }} maxTagCount={2} className="ui-field">
            {channels.map(channel => <Select.Option key={channel.id} value={channel.id}>{channel.name}</Select.Option>)}
          </Select>
        )}
        <Select mode="multiple" placeholder="产品(全部)" allowClear value={selProducts} onChange={setSelProducts} style={{ minWidth: 170 }} maxTagCount={2} className="ui-field">
          {products.map(product => <Select.Option key={product.id} value={product.id}>{product.name}</Select.Option>)}
        </Select>
        <Button size="small" icon={<LedgerIcon name="agent" />} loading={aiLoading} onClick={openAiInsight} className="ui-control">AI 经营分析</Button>
      </div>

      {/* 这一行原本是「日期范围 Tag + 共 N 笔 · X 万元」，但那个总计取的是 data.total ——
          服务端算它时不带任何日期过滤，是**建库全量累计**。于是切到「今日」后
          标签变成「08-29 ~ 08-29」而数字一字不动，正下方的卡片却是 0，
          两处相差几十倍且垂直只隔 12px，会被直接读成「这一天成交 6,518 万」。
          区间行只说区间的事；全量累计另起一行并写明它是全量。 */}
      <div style={{ marginBottom: 12, color: 'var(--dim)', fontSize: 'var(--fs-4)' }}>
        <Tag>{data?.period_range ? `${data.period_range.start} ~ ${data.period_range.end}` : '全部数据'}</Tag>
        本期 {fmtCount(data?.period?.actual_count)} · {fmtMoney(data?.period?.actual_amount)}
      </div>
      <div style={{ marginBottom: 12, color: 'var(--faint)', fontSize: 'var(--fs-6)' }}>
        建库以来累计 {fmtCount(data?.total?.actual_count)} · {fmtMoney(data?.total?.actual_amount)}（不随上方日期筛选变化）
      </div>

      {/* 四指标格（方案 §4.7）：本期实收 / 有效签约 / 退款率 / 开放预警。
          客诉率已确认不准确并下线，这里不显示。 */}
      <MetricBand dense items={[
        {
          key: 'amount', label: '本期实收', value: (period.actual_amount || 0) / 10000, unit: '万元',
          delta: dod?.actual_amount_delta != null ? dod.actual_amount_delta / 10000 : null, deltaUnit: '万（日环比）',
          series: trend.map((x) => x.amount), tone: 'up',
          hint: `有效收入 ${fmtMoney(period.effective_amount)}`,
        },
        {
          key: 'count', label: '有效签约', value: period.actual_count || 0, unit: '笔',
          delta: dod?.actual_count_delta ?? null, deltaUnit: '笔（日环比）',
          series: trend.map((x) => x.count), tone: 'upSoft',
          hint: `新签 ${period.new_sign || 0} · 续费 ${period.renewal || 0}`,
        },
        {
          key: 'refund', label: '退款率', value: period.refund_rate != null ? period.refund_rate * 100 : null, unit: '%',
          // 走势点直接用后端同口径的 refund_rate（分母 新签+续费）；此前用 refund/count（分母实收单）与主数字口径不同（复审 R3）
          series: trend.map((x) => (x.refund_rate != null ? Number(x.refund_rate) * 100 : (x.count ? (x.refund / x.count) * 100 : null))),
          tone: period.refund_rate != null && period.refund_rate * 100 >= 25 ? 'down' : period.refund_rate != null && period.refund_rate * 100 >= 15 ? 'downSoft' : 'upSoft',
          hint: `新签+续费退款 ${refundCount} 笔（不含售后）· 阈值 25%`,
        },
        {
          // 与下方预警块同源：全量未处理预警。alert_count 是"本期窗口内新触发的"，
          // 两个口径同屏会打架，把窗口内数量放到说明行里
          key: 'alerts', label: '开放预警', value: openAlerts.length, unit: '条',
          tone: openAlerts.length > 0 ? 'down' : 'mute',
          hint: `本期新触发 ${data?.alert_count || 0} 条 · 见下方预警块`,
        },
      ]} />

      {trendOption && (
        <Card size="small" className={["l2", 'ui-card'].filter(Boolean).join(' ')} title="实际收入与签约趋势" style={{ marginBottom: 16 }}>
          {/* 不再用 key 强制重建（2026-09-23）：切粒度时整图卸载重挂会把 1 秒入场动画重播一遍；
              notMerge 已保证整份替换，数据换了就在原图上 320ms 过渡到新形态 */}
          <ReactEChartsCore echarts={echarts} option={resolveChartColors(trendOption)} style={{ height: 280 }} notMerge />
        </Card>
      )}

      <Row gutter={[12, 12]}>
        <Col xs={24} lg={12}>
          <TopChannelsCard channels={data?.top_channels || []} />
          {/* 开放预警块（方案 §4.7）：左 3px 落后色 */}
          <div className="alert-block" style={{ marginTop: 12 }}>
            <div className="alert-block-title">开放预警 {openAlerts.length}</div>
            {openAlerts.length === 0
              ? <div className="alert-block-none">当前没有未处理的预警</div>
              : (() => {
                // 陈旧预警（2026-09-23）：挂了 30 天以上还没处理的，与新近的分开 —— 此前 5 月的三条旧预警
                // 一直占着这块，新触发的信号被它们淹没。陈旧的收成一行，引导去「预警」页签处理或关闭。
                const cutoff = dayjs().subtract(30, 'day');
                const isStale = (al) => al.created_at && dayjs(al.created_at).isBefore(cutoff);
                const fresh = openAlerts.filter((al) => !isStale(al));
                const stale = openAlerts.filter(isStale);
                return (
                  <>
                    {fresh.slice(0, 6).map((al) => (
                      <div className="alert-block-row" key={al.id}>
                        <span>{al.title || al.message || al.rule_name || `预警 #${al.id}`}</span>
                        <em>{al.channel_name || ''}{al.created_at ? ` · ${String(al.created_at).slice(5, 10)}` : ''}</em>
                      </div>
                    ))}
                    {fresh.length === 0 && <div className="alert-block-none">近 30 天没有新触发的预警</div>}
                    {stale.length > 0 && (
                      <div className="alert-block-stale">
                        另有 {stale.length} 条超过 30 天仍未处理（最早 {String(stale.map((a) => a.created_at).sort()[0] || '').slice(0, 10)}）
                        <Link to="/cps?tab=alerts">去预警页处理</Link>
                      </div>
                    )}
                  </>
                );
              })()}
          </div>
        </Col>
        <Col xs={24} lg={12}>
          <div className="fw">
            <div className="fw-title">
              固定窗口对照
              <Tooltip title="这三组数据是固定时间窗口，不受上方时间筛选影响，只跟随渠道和产品筛选。"><LedgerIcon name="info" style={{ color: 'var(--faint)', marginLeft: 6 }} /></Tooltip>
              <em>不随上方日期变化</em>
            </div>
            <div className="fw-head"><span>窗口</span><span>实际收入</span><span>实际签约</span><span>退款（不含售后）</span></div>
            {[
              { k: `年累计 · ${new Date().getFullYear()}`, d: yearly, refund: (Number(yearly.new_refund) || 0) + (Number(yearly.renewal_refund) || 0) },
              { k: `当季 · Q${Math.ceil((new Date().getMonth() + 1) / 3)}`, d: quarterly, refund: quarterlyRefundCount },
              { k: `昨日 · ${dayjs().subtract(1, 'day').format('MM-DD')}`, d: daily, refund: (Number(daily.new_refund) || 0) + (Number(daily.renewal_refund) || 0) },
            ].map((r) => (
              <div className="fw-row" key={r.k}>
                <span className="fw-k">{r.k}</span>
                <span className="fw-v" style={{ color: 'var(--up)' }}>{fmtMoney(r.d.actual_amount)}</span>
                <span className="fw-v">{fmtCount(r.d.actual_count)}</span>
                <span className="fw-v" style={{ color: r.refund > 0 ? 'var(--down)' : 'var(--dim)' }}>{fmtCount(r.refund)}</span>
              </div>
            ))}
          </div>
        </Col>
      </Row>

      <SurfaceModal title="CPS AI 经营分析" open={aiVisible} onCancel={() => setAiVisible(false)} footer={<Button type="primary" onClick={() => setAiVisible(false)} className="ui-control">关闭</Button>} width={760}>
        <div style={{ fontWeight: 700, fontSize: 'var(--fs-3)', marginBottom: 8 }}>{aiInsight?.headline || '暂无结论'}</div>
        {aiInsight?.performance && <p style={{ color: 'var(--dim)' }}>{aiInsight.performance}</p>}
        {aiInsight?.summary && <p style={{ color: 'var(--dim)' }}>{aiInsight.summary}</p>}
        {(aiInsight?.diagnosis || []).length > 0 && <Card size="small" title="诊断依据" style={{ marginBottom: 12 }} className="ui-card">{aiInsight.diagnosis.map((d, idx) => <div key={idx} style={{ marginBottom: 8 }}>- <b>{d.topic}</b>：{d.finding}（{d.evidence}）{d.impact ? ` → ${d.impact}` : ''}</div>)}</Card>}
        {(aiInsight?.channel_ranking || []).length > 0 && <Card size="small" title="渠道判断" style={{ marginBottom: 12 }} className="ui-card">{aiInsight.channel_ranking.map((c, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {c.channel}：{c.conclusion}，{c.reason}。{c.action}</div>)}</Card>}
        {(aiInsight?.product_ranking || []).length > 0 && <Card size="small" title="产品判断" style={{ marginBottom: 12 }} className="ui-card">{aiInsight.product_ranking.map((p, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {p.product}：{p.conclusion}，{p.reason}。{p.action}</div>)}</Card>}
        {(aiInsight?.risk_focus || aiInsight?.risks || []).length > 0 && <Card size="small" title="风险关注" style={{ marginBottom: 12 }} className="ui-card">{(aiInsight.risk_focus || aiInsight.risks || []).map((r, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {r.scope || r.level || ''} {r.risk || r.reason}：{r.evidence ? `${r.evidence}，` : ''}{r.suggestion}</div>)}</Card>}
        {(aiInsight?.next_period_actions || aiInsight?.actions || []).length > 0 && <Card size="small" title="建议动作" style={{ marginBottom: 12 }} className="ui-card">{(aiInsight.next_period_actions || aiInsight.actions || []).map((a, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {a.owner || ''} {a.action} {a.priority ? `（${a.priority}）` : ''}{a.check_metric ? `｜复盘指标：${a.check_metric}` : ''}</div>)}</Card>}
        {(aiInsight?.meeting_questions || []).length > 0 && <Card size="small" title="会上追问" className="ui-card">{aiInsight.meeting_questions.map((q, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {q}</div>)}</Card>}
      </SurfaceModal>
    </Spin>
  );
}

export default CpsDashboardTab;
