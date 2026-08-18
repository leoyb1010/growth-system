import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Row, Col, Card, DatePicker, Select, Spin, Empty, Space, Segmented, Tag, Tooltip, Button, Modal, message } from 'antd';
import { AlertOutlined, DollarOutlined, InfoCircleOutlined, RiseOutlined, TeamOutlined, RobotOutlined } from '@ant-design/icons';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent, MarkLineComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { cpsApi, cpsBus } from '../../services/cpsService';
import DeltaPill from '../ui/DeltaPill';
import SectionHeader from '../ui/SectionHeader';
import Sparkline from '../ui/Sparkline';
import dayjs from 'dayjs';
import { lazyPalette, resolveChartColors } from '../../theme/chartColor';
import MetricBand from '../ui/MetricBand';

echarts.use([LineChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, CanvasRenderer]);

// 图表在 canvas 上绘制，拿不到 CSS 变量：这里存令牌名，组件内用 useChartTokens 解析成具体色值。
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

const QUICK_RANGES = [
  { label: '今日', value: 'today', range: () => [dayjs(), dayjs()], granularity: 'day' },
  { label: '本周', value: 'this_week', range: () => [dayjs().startOf('week'), dayjs()], granularity: 'day' },
  { label: '近7天', value: '7d', range: () => [dayjs().subtract(6, 'day'), dayjs()], granularity: 'day' },
  { label: '本月', value: 'this_month', range: () => [dayjs().startOf('month'), dayjs()], granularity: 'day' },
  { label: '近30天', value: '30d', range: () => [dayjs().subtract(29, 'day'), dayjs()], granularity: 'day' },
];

const fmtMoney = (value) => {
  const number = Number(value || 0);
  if (Math.abs(number) >= 10000) return `${(number / 10000).toFixed(1)}万`;
  return number.toFixed(0);
};

const fmtSignedMoney = (value) => {
  const number = Number(value || 0);
  const sign = number > 0 ? '+' : number < 0 ? '-' : '';
  return `${sign}¥${fmtMoney(Math.abs(number))}`;
};

const fmtSignedCount = (value) => {
  const number = Number(value || 0);
  const sign = number > 0 ? '+' : '';
  return `${sign}${number}`;
};

function CpsKpiCard({ label, value, suffix, sub, delta, color, icon, alert = false, sparkline }) {
  return (
    <div className="surface-card-secondary" style={{ position: 'relative', overflow: 'hidden', padding: 20, height: '100%', borderColor: alert ? 'var(--down)' : undefined, background: alert ? 'var(--downWash)' : undefined }}>
      <div style={{ position: 'absolute', top: 0, right: 0, width: 58, height: 4, background: alert ? COLORS.error : color }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 600, marginBottom: 8 }}>{label}</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ fontSize: 30, lineHeight: 1, fontWeight: 700, color: alert ? COLORS.error : 'var(--text-1)' }}>{value}</span>
            {suffix ? <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{suffix}</span> : null}
          </div>
        </div>
        <div style={{ width: 36, height: 36, borderRadius: 0, background: `${alert ? COLORS.error : color}14`, color: alert ? COLORS.error : color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {icon}
        </div>
      </div>
      <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, minHeight: 22 }}>
        {delta !== undefined ? <DeltaPill value={delta} size="sm" /> : null}
        {sub ? <span style={{ fontSize: 11, color: alert ? 'var(--down)' : 'var(--text-3)' }}>{sub}</span> : null}
      </div>
      {sparkline?.length ? <div style={{ marginTop: 12 }}><Sparkline data={sparkline} color={alert ? COLORS.error : color} height={34} tooltipName={label} /></div> : null}
    </div>
  );
}

function DayOverDayCard({ data }) {
  const amountDeltaPct = data?.actual_amount_delta_pct;
  const currentDate = data?.current_date || '--';
  const compareDate = data?.compare_date || '--';
  const refundDelta = Number(data?.refund_count_delta) || 0;
  const refundColor = refundDelta > 0 ? COLORS.error : refundDelta < 0 ? COLORS.success : 'var(--text-2)';

  return (
    <div className="surface-card-secondary" style={{ position: 'relative', overflow: 'hidden', padding: 20, height: '100%' }}>
      <div style={{ position: 'absolute', top: 0, right: 0, width: 58, height: 4, background: COLORS.cyan }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <div style={{ fontSize: 12, color: 'var(--text-2)', fontWeight: 600, marginBottom: 8 }}>较前一日</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
            <span style={{ fontSize: 30, lineHeight: 1, fontWeight: 700, color: 'var(--text-1)' }}>¥{fmtMoney(data?.actual_amount)}</span>
            {amountDeltaPct == null ? (
              <Tag style={{ margin: 0, fontSize: 11 }}>前日为0</Tag>
            ) : (
              <DeltaPill value={amountDeltaPct * 100} suffix="%" size="sm" />
            )}
          </div>
        </div>
        <div style={{ width: 36, height: 36, borderRadius: 0, background: `${COLORS.cyan}14`, color: COLORS.cyan, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <RiseOutlined />
        </div>
      </div>
      <div style={{ marginTop: 10, fontSize: 11, color: 'var(--text-3)' }}>
        {currentDate} 对比 {compareDate}
      </div>
      <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
        <MiniStat label="实收变化" value={fmtSignedMoney(data?.actual_amount_delta)} color={(Number(data?.actual_amount_delta) || 0) >= 0 ? COLORS.error : COLORS.success} />
        <MiniStat label="签约变化" value={`${fmtSignedCount(data?.actual_count_delta)}单`} color={(Number(data?.actual_count_delta) || 0) >= 0 ? COLORS.error : COLORS.success} />
        <MiniStat label="退款变化" value={`${fmtSignedCount(refundDelta)}笔`} color={refundColor} />
      </div>
    </div>
  );
}

function MiniStat({ label, value, color }) {
  return (
    <div style={{ textAlign: 'center', padding: '4px 0' }}>
      <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{label}</div>
      <div style={{ fontSize: 16, fontWeight: 700, color: color || 'var(--text-1)', marginTop: 2 }}>{value}</div>
    </div>
  );
}

function TopChannelsCard({ channels }) {
  if (!channels?.length) return null;
  const maxAmount = Math.max(...channels.map((ch) => Number(ch.amount) || 0), 1);
  return (
    <div className="rank">
      <div className="rank-title">渠道前 5 · 本期实收<em>单位：万元</em></div>
      {channels.slice(0, 5).map((ch, idx) => {
        const pct = Math.min((Number(ch.amount || 0) / maxAmount) * 100, 100);
        const d = ch.amount_delta_pct;
        return (
          <div className="rank-row" key={ch.channel_id || idx}>
            <span className="rank-idx">{idx + 1}</span>
            <span className="rank-name" title={ch.channel_name}>{ch.channel_name}</span>
            <span className="rank-track"><i style={{ width: `${pct}%`, background: idx === 0 ? 'var(--up)' : 'var(--graphite)' }} /></span>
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
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);
  const [openAlerts, setOpenAlerts] = useState([]);
  useEffect(() => {
    let alive = true;
    cpsApi.getAlerts({ status: 'open', pageSize: 6 })
      .then((res) => {
        if (!alive || res.code !== 0) return;
        const list = Array.isArray(res.data) ? res.data : (res.data?.list || res.data?.rows || []);
        setOpenAlerts(list);
      })
      .catch(() => { /* 预警拉不到不影响看板主流程 */ });
    return () => { alive = false; };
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

  const fetchDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const params = { granularity };
      if (range?.[0] && range?.[1]) {
        params.start_date = range[0].format('YYYY-MM-DD');
        params.end_date = range[1].format('YYYY-MM-DD');
      }
      if (selChannels.length) params.channel_ids = selChannels.join(',');
      if (selProducts.length) params.product_ids = selProducts.join(',');
      const res = await cpsApi.getDashboard(params);
      if (res.code === 0) setData(res.data);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [granularity, range, selChannels, selProducts]);

  useEffect(() => { fetchDashboard(); }, [fetchDashboard]);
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
      message.error('CPS AI 分析失败');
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
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      // 图例颜色必须跟折线一致，否则 ECharts 会给图例套默认调色板（蓝/绿/黄/红）
      legend: { bottom: 0, data: ['实际收入', '新签', '续费', '退款'], textStyle: { color: 'var(--dim)' } },
      color: [COLORS.primary, COLORS.cyan, COLORS.success, COLORS.error],
      grid: { left: 58, right: 58, top: 20, bottom: 50 },
      xAxis: { type: 'category', data: dates, axisLabel: { fontSize: 11, color: COLORS.muted, rotate: dates.length > 15 ? 30 : 0 } },
      yAxis: [
        {
          type: 'value',
          name: '金额(万)',
          axisLabel: { color: COLORS.muted, formatter: value => (value / 10000).toFixed(0) },
          splitLine: { lineStyle: { type: 'dashed', color: 'var(--line)' } },
        },
        { type: 'value', name: '笔数', axisLabel: { color: COLORS.muted }, splitLine: { show: false } },
      ],
      series: [
        {
          name: '实际收入',
          type: 'line',
          yAxisIndex: 0,
          data: trend.map(item => item.amount),
          smooth: true,
          symbol: 'circle',
          symbolSize: 6,
          lineStyle: { width: 2.5, color: COLORS.primary },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'var(--upWash)' },
              { offset: 1, color: 'var(--upWash)' },
            ]),
          },
        },
        { name: '新签', type: 'line', yAxisIndex: 1, data: trend.map(item => item.new_sign), smooth: true, symbol: 'none', lineStyle: { width: 1.8, color: COLORS.cyan } },
        { name: '续费', type: 'line', yAxisIndex: 1, data: trend.map(item => item.renewal), smooth: true, symbol: 'none', lineStyle: { width: 1.8, color: COLORS.success } },
        { name: '退款', type: 'line', yAxisIndex: 1, data: trend.map(item => item.refund), smooth: true, symbol: 'none', lineStyle: { width: 1.6, color: COLORS.error, type: 'dashed' } },
      ],
    };
  }, [trend, granularity]);

  if (!data && !loading) return <Empty description="暂无数据" />;

  const dod = data?.day_over_day || null;
  const refundCount = (Number(period.new_refund) || 0) + (Number(period.renewal_refund) || 0);
  const quarterlyRefundCount = (Number(quarterly.new_refund) || 0) + (Number(quarterly.renewal_refund) || 0);

  return (
    <Spin spinning={loading}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingBottom: 12, marginBottom: 16, borderBottom: '1px solid var(--border-soft)' }}>
        <Segmented options={QUICK_RANGES.map(item => ({ label: item.label, value: item.value }))} value={activeRange} onChange={handleQuickRange} />
        <DatePicker.RangePicker
          value={range}
          onChange={value => { setRange(value || []); setActiveRange('custom'); }}
          allowClear={false}
          placeholder={['开始', '结束']}
          size="small"
        />
        {!channelId && (
          <Select mode="multiple" placeholder="渠道(全部)" allowClear value={selChannels} onChange={setSelChannels} style={{ minWidth: 170 }} maxTagCount={2}>
            {channels.map(channel => <Select.Option key={channel.id} value={channel.id}>{channel.name}</Select.Option>)}
          </Select>
        )}
        <Select mode="multiple" placeholder="产品(全部)" allowClear value={selProducts} onChange={setSelProducts} style={{ minWidth: 170 }} maxTagCount={2}>
          {products.map(product => <Select.Option key={product.id} value={product.id}>{product.name}</Select.Option>)}
        </Select>
        <Button size="small" icon={<RobotOutlined />} loading={aiLoading} onClick={openAiInsight}>AI 经营分析</Button>
      </div>

      <div style={{ marginBottom: 12, color: 'var(--text-2)', fontSize: 13 }}>
        <Tag color="var(--graphite)">{data?.period_range ? `${data.period_range.start} ~ ${data.period_range.end}` : '全部数据'}</Tag>
        共 {data?.total?.actual_count || 0} 单 · ¥{fmtMoney(data?.total?.actual_amount || 0)}
      </div>

      {/* 四指标格（方案 §4.7）：本期实收 / 有效签约 / 退款率 / 开放预警。
          客诉率已确认不准确并下线，这里不显示。 */}
      <MetricBand dense items={[
        {
          key: 'amount', label: '本期实收', value: (period.actual_amount || 0) / 10000, unit: '万元',
          delta: dod?.actual_amount_delta != null ? dod.actual_amount_delta / 10000 : null, deltaUnit: '万（日环比）',
          series: trend.map((x) => x.amount), tone: 'up',
          hint: `有效收入 ${fmtMoney(period.effective_amount)} 元`,
        },
        {
          key: 'count', label: '有效签约', value: period.actual_count || 0, unit: '笔',
          delta: dod?.actual_count_delta ?? null, deltaUnit: '笔（日环比）',
          series: trend.map((x) => x.count), tone: 'graphite',
          hint: `新签 ${period.new_sign || 0} · 续费 ${period.renewal || 0}`,
        },
        {
          key: 'refund', label: '退款率', value: period.refund_rate != null ? period.refund_rate * 100 : null, unit: '%',
          series: trend.map((x) => (x.count ? (x.refund / x.count) * 100 : null)),
          tone: period.refund_rate != null && period.refund_rate * 100 >= 25 ? 'down' : period.refund_rate != null && period.refund_rate * 100 >= 15 ? 'downSoft' : 'graphite',
          hint: `退款 ${refundCount} 笔 · 阈值 25%`,
        },
        {
          // 与下方预警块同源：全量未处理预警。alert_count 是"本期窗口内新触发的"，
          // 两个口径同屏会打架，把窗口内数量放到说明行里
          key: 'alerts', label: '开放预警', value: openAlerts.length, unit: '条',
          tone: openAlerts.length > 0 ? 'down' : 'graphite',
          hint: `本期新触发 ${data?.alert_count || 0} 条 · 见下方预警块`,
        },
      ]} />

      {trendOption && (
        <Card size="small" title="实际收入与签约趋势" style={{ marginBottom: 16 }}>
          <ReactEChartsCore key={granularity + (trend.length || 0)} echarts={echarts} option={resolveChartColors(trendOption)} style={{ height: 280 }} notMerge />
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
              : openAlerts.slice(0, 6).map((al) => (
                <div className="alert-block-row" key={al.id}>
                  <span>{al.title || al.message || al.rule_name || `预警 #${al.id}`}</span>
                  <em>{al.channel_name || ''}{al.created_at ? ` · ${String(al.created_at).slice(5, 10)}` : ''}</em>
                </div>
              ))}
          </div>
        </Col>
        <Col xs={24} lg={12}>
          <Card
            size="small"
            title={(
              <Space>
                <span>固定窗口对照</span>
                <Tooltip title="这三组数据是固定时间窗口，不受上方时间筛选影响，只跟随渠道和产品筛选。">
                  <InfoCircleOutlined style={{ color: 'var(--text-3)' }} />
                </Tooltip>
              </Space>
            )}
          >
            <Row gutter={[12, 12]}>
              <Col xs={24} sm={8}>
                <div style={miniBox}>
                  <div style={miniTitle}>年累计 · {new Date().getFullYear()}</div>
                  <Row gutter={8}>
                    <Col span={12}><MiniStat label="实际收入" value={`¥${fmtMoney(yearly.actual_amount)}`} color={COLORS.primary} /></Col>
                    <Col span={12}><MiniStat label="实际签约" value={yearly.actual_count || 0} /></Col>
                  </Row>
                </div>
                </Col>
                <Col xs={24} sm={8}>
                  <div style={miniBox}>
                    <div style={miniTitle}>当季 · Q{Math.ceil((new Date().getMonth() + 1) / 3)}</div>
                    <Row gutter={8}>
                      <Col span={12}><MiniStat label="实际收入" value={`¥${fmtMoney(quarterly.actual_amount)}`} color={COLORS.primary} /></Col>
                      <Col span={12}><MiniStat label="退款" value={`${quarterlyRefundCount}笔`} color={quarterlyRefundCount > 0 ? COLORS.error : COLORS.success} /></Col>
                    </Row>
                  </div>
                </Col>
              <Col xs={24} sm={8}>
                <div style={miniBox}>
                  <div style={miniTitle}>昨日 · {dayjs().subtract(1, 'day').format('MM-DD')}</div>
                  <Row gutter={8}>
                    <Col span={12}><MiniStat label="实际收入" value={`¥${fmtMoney(daily.actual_amount)}`} color={COLORS.primary} /></Col>
                    <Col span={12}><MiniStat label="实际签约" value={daily.actual_count || 0} /></Col>
                  </Row>
                </div>
              </Col>
            </Row>
          </Card>
        </Col>
      </Row>

      <Modal title="CPS AI 经营分析" open={aiVisible} onCancel={() => setAiVisible(false)} footer={<Button type="primary" onClick={() => setAiVisible(false)}>关闭</Button>} width={760}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>{aiInsight?.headline || '暂无结论'}</div>
        {aiInsight?.performance && <p style={{ color: 'var(--text-2)' }}>{aiInsight.performance}</p>}
        {aiInsight?.summary && <p style={{ color: 'var(--text-2)' }}>{aiInsight.summary}</p>}
        {(aiInsight?.diagnosis || []).length > 0 && <Card size="small" title="诊断依据" style={{ marginBottom: 12 }}>{aiInsight.diagnosis.map((d, idx) => <div key={idx} style={{ marginBottom: 8 }}>- <b>{d.topic}</b>：{d.finding}（{d.evidence}）{d.impact ? ` → ${d.impact}` : ''}</div>)}</Card>}
        {(aiInsight?.channel_ranking || []).length > 0 && <Card size="small" title="渠道判断" style={{ marginBottom: 12 }}>{aiInsight.channel_ranking.map((c, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {c.channel}：{c.conclusion}，{c.reason}。{c.action}</div>)}</Card>}
        {(aiInsight?.product_ranking || []).length > 0 && <Card size="small" title="产品判断" style={{ marginBottom: 12 }}>{aiInsight.product_ranking.map((p, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {p.product}：{p.conclusion}，{p.reason}。{p.action}</div>)}</Card>}
        {(aiInsight?.risk_focus || aiInsight?.risks || []).length > 0 && <Card size="small" title="风险关注" style={{ marginBottom: 12 }}>{(aiInsight.risk_focus || aiInsight.risks || []).map((r, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {r.scope || r.level || ''} {r.risk || r.reason}：{r.evidence ? `${r.evidence}，` : ''}{r.suggestion}</div>)}</Card>}
        {(aiInsight?.next_period_actions || aiInsight?.actions || []).length > 0 && <Card size="small" title="建议动作" style={{ marginBottom: 12 }}>{(aiInsight.next_period_actions || aiInsight.actions || []).map((a, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {a.owner || ''} {a.action} {a.priority ? `（${a.priority}）` : ''}{a.check_metric ? `｜复盘指标：${a.check_metric}` : ''}</div>)}</Card>}
        {(aiInsight?.meeting_questions || []).length > 0 && <Card size="small" title="会上追问">{aiInsight.meeting_questions.map((q, idx) => <div key={idx} style={{ marginBottom: 8 }}>- {q}</div>)}</Card>}
      </Modal>
    </Spin>
  );
}

const miniBox = { background: 'var(--bg-muted)', border: '1px solid var(--border-soft)', borderRadius: 0, padding: 10, height: '100%' };
const miniTitle = { fontSize: 12, color: 'var(--text-2)', marginBottom: 6, fontWeight: 600 };

export default CpsDashboardTab;
