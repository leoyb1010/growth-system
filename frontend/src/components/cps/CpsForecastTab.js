import SurfaceModal from '../ui/SurfaceModal';
import ForecastPeriodBoundary from '../dashboard/ForecastPeriodBoundary';
import { parseDimensionIds } from '../dashboard/homeData';
import { useSearchParams } from 'react-router-dom';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Row, Col, Card, Select, Segmented, Slider, Switch, InputNumber, Button, Spin, Tag, Tooltip, Space, Table, Alert, message } from 'antd';
import EmptyState from '../EmptyState';
import PageSkeleton from '../ui/PageSkeleton';

import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, MarkAreaComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { cpsApi } from '../../services/cpsService';
import SectionHeader from '../ui/SectionHeader';
import { useTheme } from '../../theme/ThemeProvider';
import { lazyPalette, resolveChartColors } from '../../theme/chartColor';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';
import { fmtYuan, fmtInt, fmtPct, fmtSignedPct, isMissing, num0 } from '../../utils/format';

echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, MarkAreaComponent, CanvasRenderer]);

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

const CONFIDENCE = { high: '高置信', medium: '中置信', low: '低置信·参考' };

const FACTOR_PRESETS = [
  { label: '停投', value: 0 },
  { label: '腰斩', value: 50 },
  { label: '维持', value: 100 },
  { label: '加投', value: 150 },
];

// 金额走 utils/format：≥1 亿「X.XX 亿元」、≥1 万「X.X 万元」、否则「N 元」；百分数带符号；缺失「—」（2026-10-17 统一）
const money = (value) => fmtYuan(value, { yi: true });

function ConfidenceBadge({ level }) {
  return (
    <span style={{
      fontSize: 'var(--fs-6)', fontWeight: 600, color: 'var(--dim)',
      background: 'var(--sunk)', border: '1px solid var(--line)', padding: '2px 8px',
    }}>{CONFIDENCE[level] || CONFIDENCE.low}</span>
  );
}

export function ForecastCard({ h, scenarioActive }) {
  const deltaNeg = (h.delta?.amount || 0) < 0;
  const deltaColor = (h.delta?.amount || 0) === 0 ? 'var(--faint)' : deltaNeg ? COLORS.error : COLORS.success;
  return (
    <div className="surface-card-secondary" style={{ padding: 18, height: '100%', position: 'relative', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', top: 0, right: 0, width: 56, height: 4, background: COLORS.primary }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ fontSize: 'var(--fs-4)', fontWeight: 700, color: 'var(--ink)' }}>{h.label}</span>
        <ConfidenceBadge level={h.confidence} />
      </div>
      {/* 区间不进正文（2026-08-29 用户拍板），悬停主数字可看 */}
      <Tooltip title={`预测区间 ${money(h.baseline.p25)} ~ ${money(h.baseline.p75)}（推算、非对账数字）`}>
        <div key={h.baseline.p50} className="value-commit" style={{ fontSize: 'var(--fs-1)', lineHeight: 1.1, fontWeight: 700, color: 'var(--ink)', cursor: 'help' }}>{money(h.baseline.p50)}</div>
      </Tooltip>
      <div style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)', marginTop: 6 }}>
        已落袋 {money(h.actual_to_date)} · 待预测 {h.projected_days} 天
      </div>
      {scenarioActive && (
        <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--line)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <span style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>情景预测</span>
            <span key={h.scenario.p50} className="value-commit" style={{ fontSize: 'var(--fs-3)', fontWeight: 700, color: 'var(--ink)' }}>{money(h.scenario.p50)}</span>
          </div>
          <div style={{ marginTop: 4, textAlign: 'right', fontSize: 'var(--fs-4)', fontWeight: 700, color: deltaColor }}>
            {deltaNeg ? '▼' : (h.delta.amount > 0 ? '▲' : '')} {money(Math.abs(h.delta.amount))}（{fmtSignedPct(h.delta.pct)}）
          </div>
        </div>
      )}
      <div style={{ marginTop: 10, fontSize: 'var(--fs-6)', color: 'var(--faint)', display: 'flex', justifyContent: 'space-between' }}>
        <span>续费地板 {money(h.breakdown.renewal_floor)}</span>
        <span>新签 {money(scenarioActive ? h.breakdown.newsign_scenario : h.breakdown.newsign_baseline)}</span>
      </div>
    </div>
  );
}

/* ══════════════════════════════════════════════════════════════════
 * 月度队列（cohort）区块
 * 回答的是日流速模型答不出的那个问题：**这个月签的人，往后每个月还会付多少**。
 * 2026-08 新签塌方 93%，当月实收只掉 20%（收的是 5–7 月队列的续费），
 * 真正的窟窿在 9/10/11 月才逐月显形 —— 这一块就是把它提前摆出来。
 * ══════════════════════════════════════════════════════════════════ */

// 参数来源标签：让人一眼看出这个数是「从数据滚出来的」还是「人工填的」
function ParamChip({ label, value, suffix = '', hint, overridden }) {
  return (
    <Tooltip title={hint}>
      <span style={{
        display: 'inline-flex', alignItems: 'baseline', gap: 6, padding: '3px 10px',
        border: `1px solid ${overridden ? 'var(--up)' : 'var(--line)'}`,
        background: overridden ? 'var(--upWash)' : 'var(--sunk)',
        borderRadius: 4, fontSize: 'var(--fs-5)', color: 'var(--dim)', cursor: 'help',
      }}>
        <span>{label}</span>
        <b style={{ color: 'var(--ink)', fontSize: 'var(--fs-5)' }}>{value == null ? '—' : value}{suffix}</b>
        {overridden && <span style={{ fontSize: 'var(--fs-6)', color: 'var(--up)' }}>人工口径</span>}
      </span>
    </Tooltip>
  );
}

const OVERRIDE_FIELDS = [
  { key: 'keep', label: '排退存活率 keep', step: 0.01, min: 0, max: 1, hint: '1 − 新签退款/新签。默认按渠道近 90 天滚算（实测 0.83–0.87）。' },
  { key: 'arpu_new', label: '首单 ARPU', step: 0.1, min: 0, max: 1000, hint: '新签金额/新签单，实测 49.9。首月 GMV = 新签 × keep × 首单 ARPU。' },
  { key: 'arpu_ren', label: '续费 ARPU', step: 0.1, min: 0, max: 1000, hint: '续费金额/续费单，实测 36.8–42.5，默认取最近一个月（这个数在往上走）。' },
  { key: 'retention', label: '月留存 r', step: 0.01, min: 0.3, max: 0.99, hint: '第 k 期存活比例按 r^k 衰减（几何长尾，不是 3 个月断崖）。默认用池递推口径实测值。' },
];

function CohortSection({ chartMode, data, loading, error, onRetry, overrides, onOverride, onResetOverrides }) {
  const monthly = useMemo(() => data?.monthly || [], [data]);
  const params = data?.params || {};
  const gap = data?.cohort_gap;

  const chartOption = useMemo(() => {
    if (!monthly.length) return null;
    // 只画最近 6 个实际月 + 全部预测月，太长的历史会把未来挤没
    const actualTail = monthly.filter((m) => m.is_actual).slice(-6);
    const future = monthly.filter((m) => !m.is_actual);
    const rows = actualTail.concat(future);
    // 着色基准 = 近 3 个实际月均值，不是最近一个月：最近月若是塌方月（2026-08），
    // 之后每个月只要比它高就全红，视觉上像「回升」，其实仍远低于常态
    const baseRows = actualTail.slice(-3);
    const lastActual = baseRows.length ? baseRows.reduce((s, m) => s + num0(m.total_gmv), 0) / baseRows.length : null;
    // 语义色：实际=中性石墨；预测按方向着色（高于近 3 月均值=达成红，低于=风险绿）
    const barColor = (r) => {
      if (r.is_actual) return 'var(--graphite)';
      if (lastActual == null) return 'var(--graphite)';
      return r.total_gmv >= lastActual ? 'var(--up)' : 'var(--down)';
    };
    return {
      tooltip: {
        trigger: 'axis',
        formatter: (ps) => {
          const r = rows[ps[0].dataIndex];
          const band = r.is_actual ? '' : `<br/>区间 ${money(r.p25)} ~ ${money(r.p75)}`;
          return [
            `<b>${r.month}</b>${r.is_actual ? '（实际）' : r.is_partial ? '（当月·未完）' : '（预测）'}`,
            `合计 ${money(r.total_gmv)}${band}`,
            `首月 ${money(r.first_month_gmv)}｜续费 ${money(r.renewal_gmv)}`,
            `新签 ${fmtInt(r.new_sign_count, { unit: ' 单' })}｜续费 ${fmtInt(r.renewal_count, { unit: ' 单' })}`,
          ].join('<br/>');
        },
      },
      grid: { left: 56, right: 20, top: 16, bottom: 34 },
      xAxis: { type: 'category', data: rows.map((r) => r.month.slice(2)), axisLabel: { fontSize: 11.5, color: COLORS.muted } },
      yAxis: { type: 'value', name: '月 GMV(万)', axisLabel: { color: COLORS.muted, formatter: (v) => (v / 10000).toFixed(0) }, splitLine: { lineStyle: { type: 'dashed', color: 'var(--line)' } } },
      series: [{
        type: 'bar', barMaxWidth: 34,
        data: rows.map((r) => ({ value: r.total_gmv, itemStyle: { color: barColor(r), opacity: r.is_actual ? 1 : 0.85 } })),
      }],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- COLORS 在读取时解析根节点当前主题的令牌
  }, [monthly, chartMode]);

  const columns = [
    { title: '月份', dataIndex: 'month', width: 92, render: (v, r) => (<span style={{ fontWeight: r.is_actual ? 400 : 600 }}>{v}{r.is_partial ? ' ·未完' : ''}</span>) },
    { title: '口径', dataIndex: 'is_actual', width: 68, render: (v) => (<span style={{ fontSize: 'var(--fs-6)', color: v ? 'var(--faint)' : 'var(--dim)' }}>{v ? '实际' : '预测'}</span>) },
    { title: '新签(单)', dataIndex: 'new_sign_count', align: 'right', render: (v) => fmtInt(v) },
    { title: '续费(单)', dataIndex: 'renewal_count', align: 'right', render: (v) => fmtInt(v) },
    { title: '首月 GMV', dataIndex: 'first_month_gmv', align: 'right', render: (v) => `${money(v)}` },
    { title: '续费 GMV', dataIndex: 'renewal_gmv', align: 'right', render: (v) => `${money(v)}` },
    {
      title: '合计',
      dataIndex: 'total_gmv',
      align: 'right',
      render: (v, r) => (
        <Tooltip title={r.is_actual ? '已发生，不含区间' : `区间 ${money(r.p25)} ~ ${money(r.p75)}（参数敏感度）`}>
          <b style={{ cursor: 'help' }}>{money(v)}</b>
        </Tooltip>
      ),
    },
    { title: '贡献队列', dataIndex: 'cohorts_contributing', align: 'right', render: (v) => (v == null ? '—' : `${v} 个`) },
  ];

  if (error) {
    return (
      <EmptyState compact variant="error" title="队列模型没能加载出来" reason={`${error}。这不是“没有数据”，请重试。`}
        extra={<Button onClick={onRetry} className="ui-control">重新加载队列模型</Button>} />
    );
  }
  if (!data && loading) return <PageSkeleton variant="panel" />;
  if (data?.insufficient_data) {
    return <EmptyState compact variant="data" title="队列模型暂不可用" reason={data.reason || '月度历史不足，攒够几个月的日报后自动可用。'} />;
  }
  if (!data) return null;

  const ovList = params.overrides_applied || [];
  const isOv = (k) => ovList.includes(k);

  return (
    <Spin spinning={loading}>
      {gap && (
        <Alert
          type="error"
          showIcon={false}
          style={{ marginBottom: 12, borderRadius: 4, borderLeft: '3px solid var(--down)' }}
          message={<span style={{ fontWeight: 700 }}>队列断档：{gap.anchor_month} 排退后新签比前 3 个月均值低 {gap.drop_pct}%</span>}
          description={(
            <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>
              <div style={{ marginBottom: 4 }}>影响是滞后的 —— 当月实收多半还看不出来（收的是往月队列的续费）。按队列模型：</div>
              {(gap.impacts || []).map((i) => (
                <div key={i.month}>· {i.month}（第 {i.horizon} 个月）续费预计 {money(i.renewal_gmv)}，比不断档少 {money(i.lost_gmv)}（少 {fmtPct(isMissing(i.drop_pct) ? null : Math.abs(Number(i.drop_pct)), 1, { trim: true })}）</div>
              ))}
            </div>
          )}
        />
      )}

      {/* 参数行：用了什么数、从哪来的、被谁改过 */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 12 }}>
        <ParamChip label="排退存活" value={params.keep} overridden={isOv('keep')} hint="keep = 1 − 新签退款/新签，按渠道近 90 天滚算" />
        <ParamChip label="首单 ARPU" value={params.arpu_new} suffix=" 元" overridden={isOv('arpu_new')} hint="新签金额/新签单。首月 GMV = 新签 × keep × 首单 ARPU" />
        <ParamChip label="续费 ARPU" value={params.arpu_ren} suffix=" 元" overridden={isOv('arpu_ren')} hint={`续费金额/续费单，取窗口 ${(params.arpu_window_months || []).join('、') || '—'}`} />
        <ParamChip label="月留存" value={params.retention} overridden={isOv('retention')} hint={`来源：${params.retention_source}｜池递推 ${params.retention_candidates?.pool_recursion ?? '—'}，退款口径 ${params.retention_candidates?.refund_adjusted ?? '—'}`} />
        <ParamChip label="生命周期" value={params.lifetime_months} suffix=" 月" hint="几何长尾的期数和 1/(1−r)：r=0.69 对应 3.2 个月，r=0.84 对应 6.4 个月" />
        <ParamChip label="支付通道覆盖" value={params.pay_channel_coverage_pct} suffix="%" hint={`日报里带支付通道的行占比。8 月新签塌方的根因就是支付通道风控，覆盖率为 0 时这个维度在系统里等于不存在（已标记 ${fmtInt(params.pay_channel_tagged_rows)}/${fmtInt(params.pay_channel_total_rows)} 行）`} />
        <ParamChip label="真实队列曲线" value={params.cohort_table_rows} suffix=" 行" hint="续费队列台账（cps_renewal_cohorts）的行数。有数据的签约月会用实测第 k 期扣费成功率替换几何 r^k；为 0 时全部走几何近似" />
      </div>

      {/* 人工口径覆盖 */}
      <Card size="small" style={{ marginBottom: 14, background: 'var(--sunk)' }}
        title={(
          <Space>
            <LedgerIcon name="edit" style={{ color: 'var(--graphite)' }} />
            <span>人工口径</span>
            <Tooltip title="不确定就留空 —— 留空时用数据滚算值。填了的项会在上面的参数行标成「人工口径」，并进入区间重算。">
              <LedgerIcon name="info" style={{ color: 'var(--faint)' }} />
            </Tooltip>
          </Space>
        )}
        extra={ovList.length > 0 && <Button size="small" type="link" onClick={onResetOverrides} className="ui-control">恢复实测值</Button>}
       className="ui-card">
        <Row gutter={[16, 10]}>
          {OVERRIDE_FIELDS.map((f) => (
            <Col xs={12} md={6} key={f.key}>
              <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 4 }}>
                {f.label}
                <Tooltip title={f.hint}><LedgerIcon name="info" style={{ color: 'var(--faint)', marginLeft: 4 }} /></Tooltip>
              </div>
              <InputNumber
                size="small" style={{ width: '100%' }}
                min={f.min} max={f.max} step={f.step}
                placeholder={params[f.key] == null ? '实测值不可用' : `实测 ${params[f.key]}`}
                value={overrides[f.key] ?? null}
                onChange={(v) => onOverride(f.key, v)}
               className="ui-field"/>
            </Col>
          ))}
        </Row>
      </Card>

      {chartOption && (
        <Card size="small" style={{ marginBottom: 12 }}
          title="月 GMV：实际 → 队列推演"
          extra={(
            <span style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>
              石墨=实际 · <span style={{ color: 'var(--up)' }}>红=高于近 3 月均值</span> · <span style={{ color: 'var(--down)' }}>绿=低于（下滑）</span>
            </span>
          )} className="ui-card">
          <ReactEChartsCore echarts={echarts} option={resolveChartColors(chartOption)} style={{ height: 260 }} notMerge />
        </Card>
      )}

      <Table
        size="small" rowKey="month" pagination={false}
        dataSource={monthly.slice(-12)} columns={columns} scroll={{ x: 760 }}
       className="ui-table"/>

      <div style={{ marginTop: 10, fontSize: 'var(--fs-6)', color: 'var(--faint)', lineHeight: 1.7 }}>
        * 口径：首月 GMV = 新签 × keep × 首单 ARPU；第 k 期续费 = 新签 × keep × r<sup>k</sup> × 续费 ARPU；
        月 GMV = 首月 + Σ 各队列当期续费 − 售后退款（与看板实收同口径）。
        <br />
        * 区间来自参数敏感度（keep 与月留存各 ±1 个标准误重算），不是拍出来的常数带；已发生的月份不带区间。
        <br />
        * 未来月新签默认沿用当月水平，不做趋势外推；要看别的假设就在上面填「人工口径」。
      </div>
    </Spin>
  );
}

function LiveCpsForecastTab({ channelId }) {
  // ThemeProvider 在 layout effect 写入根节点令牌。提交后再读一次，避免 canvas 沿用上一套色值。
  const { mode } = useTheme();
  const [chartMode, setChartMode] = useState(mode);
  useLayoutEffect(() => { setChartMode(mode); }, [mode]);
  const [scopeParams, setScopeParams] = useSearchParams();
  const [channels, setChannels] = useState([]);
  const [products, setProducts] = useState([]);
  const [selChannels, setSelChannels] = useState(() => parseDimensionIds(scopeParams.get('channel_ids')));
  const [selProducts, setSelProducts] = useState(() => parseDimensionIds(scopeParams.get('product_ids')));
  const changeDimension = (key, setter) => values => {
    setter(values);
    setScopeParams(previous => {
      const next = new URLSearchParams(previous);
      if (values.length) next.set(key, values.join(','));
      else next.delete(key);
      return next;
    }, { replace: true });
  };
  useEffect(() => {
    setSelChannels(parseDimensionIds(scopeParams.get('channel_ids')));
    setSelProducts(parseDimensionIds(scopeParams.get('product_ids')));
  }, [scopeParams]);

  const [factor, setFactor] = useState(100);          // 新签强度 %
  const [recover, setRecover] = useState(false);
  const [recoverDays, setRecoverDays] = useState(14);
  const [decay, setDecay] = useState(0);              // 续费衰减 %/月
  const [targetProducts, setTargetProducts] = useState([]); // 情景作用的产品线(空=全部)

  const [breakdownOpen, setBreakdownOpen] = useState(false);   // 产品线拆分默认折叠
  const [cohortOpen, setCohortOpen] = useState(false);         // 月度队列默认折叠：分周期预测才是这页的主体
  const [showAllProducts, setShowAllProducts] = useState(false); // 展开后是否显示全部产品线

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true); // 初始即加载态，避免首屏闪"暂无数据"
  const [loadError, setLoadError] = useState(null);
  const [aiInsight, setAiInsight] = useState(null);
  const [aiVisible, setAiVisible] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);

  // 月度队列模型（独立取数：与日流速模型口径不同，且不该拖慢那条被快照任务复用的路径）
  const [cohort, setCohort] = useState(null);
  const [cohortLoading, setCohortLoading] = useState(true);
  const [cohortError, setCohortError] = useState(null);
  const [overrides, setOverrides] = useState({});

  const scenarioActive = factor !== 100 || decay > 0;

  useEffect(() => {
    cpsApi.getChannels().then(res => { if (res.code === 0) setChannels(res.data || []); }).catch(() => {});
    cpsApi.getProducts().then(res => { if (res.code === 0) setProducts(res.data || []); }).catch(() => {});
  }, []);

  const buildScenarioParams = useCallback(() => {
    const p = {};
    if (selChannels.length) p.channel_ids = selChannels.join(',');
    if (selProducts.length) p.product_ids = selProducts.join(',');
    p.new_sign_factor = factor / 100;
    if (recover) p.recover_after_days = recoverDays;
    if (decay > 0) p.renewal_decay_monthly = decay / 100;
    if (targetProducts.length) p.target_product_ids = targetProducts.join(',');
    return p;
  }, [selChannels, selProducts, factor, recover, recoverDays, decay, targetProducts]);

  // 2026-08-29 审计 FE-N1：防抖只合并请求不防乱序，连续调参时旧响应可能后到，只认最后一次
  const reqSeq = useRef(0);

  const fetchForecast = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await cpsApi.getForecast(buildScenarioParams());
      if (seq !== reqSeq.current) return;
      if (res.code === 0) setData(res.data);
      else setLoadError(res.message || '加载预测失败');
    } catch (err) {
      if (seq !== reqSeq.current) return;
      // 原来这里静默 setData(null)：接口 500 会被渲染成「暂无预测数据」——把故障说成空态
      setLoadError(notifyFetchError(err, '加载预测失败'));
      setData(null);
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [buildScenarioParams]);

  // 防抖：拖动滑块/连续调参时合并为一次请求，避免猛刷线上接口
  useEffect(() => {
    const t = setTimeout(() => { fetchForecast(); }, 350);
    // 调参/卸载即作废在途请求，防旧响应倒灌与卸载后 setState
    return () => { clearTimeout(t); reqSeq.current += 1; };
  }, [fetchForecast]);

  // ── 月度队列：独立的 seq/alive 竞态守卫（与上面那条互不干扰）──
  const cohortSeq = useRef(0);
  const buildCohortParams = useCallback(() => {
    const p = {};
    if (selChannels.length) p.channel_ids = selChannels.join(',');
    if (selProducts.length) p.product_ids = selProducts.join(',');
    for (const [k, v] of Object.entries(overrides)) {
      if (v !== null && v !== undefined && v !== '') p[k] = v;
    }
    return p;
  }, [selChannels, selProducts, overrides]);

  const fetchCohort = useCallback(async () => {
    const seq = ++cohortSeq.current;
    setCohortLoading(true);
    setCohortError(null);
    try {
      const res = await cpsApi.getCohortForecast(buildCohortParams());
      if (seq !== cohortSeq.current) return;
      if (res.code === 0) setCohort(res.data);
      else setCohortError(res.message || '加载队列模型失败');
    } catch (err) {
      if (seq !== cohortSeq.current) return;
      // 失败必须说是失败：画成「暂无数据」等于把故障说成空态
      setCohortError(notifyFetchError(err, '加载队列模型失败'));
      setCohort(null);
    } finally {
      if (seq === cohortSeq.current) setCohortLoading(false);
    }
  }, [buildCohortParams]);

  useEffect(() => {
    const t = setTimeout(() => { fetchCohort(); }, 350);
    return () => { clearTimeout(t); cohortSeq.current += 1; };
  }, [fetchCohort]);

  const handleOverride = useCallback((key, value) => {
    setOverrides((prev) => {
      const next = { ...prev };
      if (value === null || value === undefined || value === '') delete next[key];
      else next[key] = value;
      return next;
    });
  }, []);
  const resetOverrides = useCallback(() => setOverrides({}), []);

  const openAi = async () => {
    setAiLoading(true);
    try {
      const res = await cpsApi.forecastInsight(buildScenarioParams());
      if (res.code === 0) { setAiInsight(res.data); setAiVisible(true); }
      else message.error(res.message || 'AI 解读失败');
    } catch {
      message.error('AI 解读失败');
    } finally {
      setAiLoading(false);
    }
  };

  const model = data?.model || {};
  const series = useMemo(() => data?.series_weekly || [], [data]);

  const chartOption = useMemo(() => {
    if (!series.length) return null;
    const dates = series.map(s => String(s.week).slice(5));
    const lastActualIdx = series.reduce((acc, s, i) => (s.actual != null ? i : acc), 0);
    const seriesArr = [
      {
        name: '历史实际', type: 'line', smooth: true, symbol: 'circle', symbolSize: 5,
        data: series.map(s => s.actual), connectNulls: false,
        lineStyle: { width: 2.5, color: COLORS.primary },
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: 'var(--upWash)' }, { offset: 1, color: 'var(--upWash)' }]) },
        markLine: {
          symbol: 'none', silent: true,
          data: [{ xAxis: dates[lastActualIdx], label: { formatter: '今天', color: COLORS.muted, fontSize: 11.5 }, lineStyle: { type: 'dashed', color: COLORS.muted } }],
        },
      },
      { name: '基准预测', type: 'line', smooth: true, symbol: 'none', data: series.map(s => s.baseline), connectNulls: true, lineStyle: { width: 2, color: COLORS.success, type: 'dashed' } },
    ];
    if (scenarioActive) {
      seriesArr.push({ name: '情景预测', type: 'line', smooth: true, symbol: 'none', data: series.map(s => s.scenario), connectNulls: true, lineStyle: { width: 2, color: COLORS.error, type: 'dashed' } });
    }
    return {
      tooltip: { trigger: 'axis', valueFormatter: v => (v == null ? '—' : `${money(v)}`) },
      legend: { bottom: 0, data: seriesArr.map(s => s.name) },
      grid: { left: 56, right: 24, top: 16, bottom: 44 },
      xAxis: { type: 'category', data: dates, axisLabel: { fontSize: 11.5, color: COLORS.muted, rotate: dates.length > 18 ? 35 : 0 } },
      yAxis: { type: 'value', name: '周实收(万)', axisLabel: { color: COLORS.muted, formatter: v => (v / 10000).toFixed(0) }, splitLine: { lineStyle: { type: 'dashed', color: 'var(--line)' } } },
      series: seriesArr,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 主题提交后重新读取惰性调色板
  }, [series, scenarioActive, chartMode]);

  // 取数失败必须明说并给重试入口——「暂无预测数据」只留给真正的空结果
  if (!data && loadError) return <EmptyState variant="error" title="CPS 预测没能加载出来" reason={`${loadError}。这不是“没有数据”，请重试。`} extra={<Button onClick={fetchForecast} className="ui-control">重新加载</Button>} />;
  if (!data && loading) return <PageSkeleton variant="dashboard" />;
  if (!data) return <EmptyState variant="data" title="还没有足够的 CPS 日报来做预测" reason="先在「明细数据」导入最近几周的日报，这里会自动算出流速与区间。" />;
  const insufficient = data?.insufficient_data;

  return (
    <Spin spinning={loading}>
      {/* 维度筛选 */}
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingBottom: 12, marginBottom: 14, borderBottom: '1px solid var(--line)' }}>
        {!channelId && (
          <Select mode="multiple" placeholder="渠道(全部)" allowClear value={selChannels} onChange={changeDimension('channel_ids', setSelChannels)} style={{ minWidth: 170 }} maxTagCount={2} className="ui-field">
            {channels.map(c => <Select.Option key={c.id} value={c.id}>{c.name}</Select.Option>)}
          </Select>
        )}
        <Select mode="multiple" placeholder="产品(全部)" allowClear value={selProducts} onChange={changeDimension('product_ids', setSelProducts)} style={{ minWidth: 170 }} maxTagCount={2} className="ui-field">
          {products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}
        </Select>
        <Button size="small" type="primary" ghost icon={<LedgerIcon name="agent" />} loading={aiLoading} onClick={openAi} disabled={insufficient} className="ui-control">AI 预测解读</Button>
      </div>

      {insufficient ? (
        <EmptyState variant="data" title="暂不给出预测" reason={data?.message || '连续日数据不足，无法给出可信预测。'} />
      ) : (
        <>
          {/* 新签情景模拟器 */}
          <Card size="small" style={{ marginBottom: 16, background: 'var(--sunk)' }}
            title={<Space><LedgerIcon name="bolt" style={{ color: 'var(--graphite)' }} /><span>新签情景模拟</span>
              <Tooltip title="续费(连包)是稳定地板，业务波动主要来自新签。拨动下面的新签强度，看它对各周期结果的冲击。">
                <LedgerIcon name="info" style={{ color: 'var(--faint)' }} />
              </Tooltip></Space>} className="ui-card">
            <Row gutter={[20, 12]} align="middle">
              <Col xs={24} md={10}>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 6 }}>新签强度（相对近期日均）：<b style={{ color: factor < 100 ? COLORS.success : factor > 100 ? COLORS.error : 'var(--ink)' }}>{factor}%</b></div>
                <Segmented size="small" options={FACTOR_PRESETS} value={factor} onChange={setFactor} style={{ marginBottom: 8 }}  className="ui-field"/>
                <Slider min={0} max={300} step={10} value={factor} onChange={setFactor} marks={{ 0: '0', 100: '维持', 200: '2x', 300: '3x' }} />
              </Col>
              <Col xs={24} md={7}>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 6 }}>
                  <Switch size="small" checked={recover} onChange={setRecover} /> <span style={{ marginLeft: 6 }}>设定恢复</span>
                </div>
                <Space>
                  {/* antd 5 已弃用 InputNumber 的 addonAfter（会刷废弃警告）。
                      单位放在输入框外面，也更容易被读屏念对。 */}
                  <InputNumber size="small" min={1} max={180} disabled={!recover} value={recoverDays}
                    onChange={v => setRecoverDays(v || 1)} style={{ width: 88 }}  className="ui-field"/>
                  <span style={{ marginLeft: 6, color: 'var(--dim)' }}>天后恢复</span>
                </Space>
              </Col>
              <Col xs={24} md={7}>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 6 }}>续费月衰减：<b>{decay}%/月</b>
                  <Tooltip title="情景假设：从生效日起，(目标)产品线的续费按此比例逐月线性流失，可蚀到 0。用于模拟停止获客后续包用户的自然跑掉。独立于新签强度——只拉这个也会生效。注意：这是'月侵蚀速率'不是'总额打折'——X% 表示每过一个月续费再多掉 X 个百分点(累计)，且只蚀续费、不动新签与已落袋；因此越靠未来的周期(下季度/本年度)影响越大，几乎全是已发生的近周期几乎不受影响。要让全年大致少 10%，约设 7~8%/月即可。">
                    <LedgerIcon name="info" style={{ color: 'var(--faint)', marginLeft: 4 }} />
                  </Tooltip>
                </div>
                <Slider min={0} max={40} step={1} value={decay} onChange={setDecay} marks={{ 0: '0', 20: '20%', 40: '40%' }} />
              </Col>
            </Row>
            <Row style={{ marginTop: 4 }}>
              <Col span={24}>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginBottom: 6 }}>情景作用范围
                  <Tooltip title="默认作用于全部产品线。选定某条/某几条产品线后，上面的新签强度与续费衰减只作用于这些线，其余产品线维持基准——用于'停某条产品线'的测算。">
                    <LedgerIcon name="info" style={{ color: 'var(--faint)', marginLeft: 4 }} />
                  </Tooltip>
                </div>
                <Select mode="multiple" allowClear placeholder="全部产品线（不指定）" value={targetProducts} onChange={setTargetProducts}
                  style={{ width: '100%' }} maxTagCount={4} optionFilterProp="children" className="ui-field">
                  {(data?.product_breakdown || []).map(p => (
                    <Select.Option key={p.product_id} value={p.product_id}>{p.name}（日均{money(p.total_daily)}·{p.share_pct}%）</Select.Option>
                  ))}
                </Select>
              </Col>
            </Row>
          </Card>

          {/* 模型口径 */}
          <div style={{ marginBottom: 14, fontSize: 'var(--fs-5)', color: 'var(--dim)', display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <Tag>锚点 {data?.as_of}</Tag>
            <span>连续数据 {data?.data_days} 天</span>
            <span>· 续费日均 {money(model.renewal_daily)}</span>
            <span>· 新签日均 {money(model.newsign_daily)}</span>
            <Tag color={model.renewal_share_pct >= 60 ? 'var(--up)' : 'var(--downSoft)'}>续费占比 {model.renewal_share_pct}%</Tag>
            <span>· 日波动 {money(model.daily_volatility)}</span>
            <span>· 趋势 R² {model.trend_r2}</span>
          </div>

          {/* 产品线拆分（默认折叠，点标题展开） */}
          {(data?.product_breakdown || []).length > 0 && (
            <Card size="small" style={{ marginBottom: 16 }} styles={{ body: breakdownOpen ? undefined : { padding: 0 } }}
              title={(
                <div role="button" tabIndex={0} aria-expanded={breakdownOpen}
                  onClick={() => setBreakdownOpen(o => !o)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setBreakdownOpen(o => !o); } }}
                  style={{ cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center', gap: 6 }}>
                  {breakdownOpen ? <LedgerIcon name="chevronDown" style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }} /> : <LedgerIcon name="chevronRight" style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }} />}
                  <span>产品线拆分</span>
                  <Tag style={{ margin: 0 }}>{data.product_breakdown.length} 条</Tag>
                  {targetProducts.length > 0 && <Tag style={{ margin: 0 }}>已指定 {targetProducts.length} 条</Tag>}
                  <Tooltip title="按近窗净日均拆分各产品线。点「停此线」= 该线新签归零 + 续费按30%/月跑掉(可在上方继续调衰减)，看停掉这条线对各周期的影响。">
                    <LedgerIcon name="info" style={{ color: 'var(--faint)' }} onClick={(e) => e.stopPropagation()} /></Tooltip>
                </div>
              )} className="ui-card">
              {breakdownOpen && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 8 }}>
                    {(showAllProducts ? data.product_breakdown : data.product_breakdown.slice(0, 6)).map(p => {
                      const isTarget = targetProducts.includes(p.product_id);
                      return (
                        <div key={p.product_id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '6px 10px', borderRadius: 0, border: '1px solid var(--line)', background: isTarget ? 'var(--upWash)' : 'var(--sunk)' }}>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 'var(--fs-5)', fontWeight: 600, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</div>
                            <div style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>日均 {money(p.total_daily)} · 占{p.share_pct}% · 新签{money(p.newsign_daily)}/续费{money(p.renewal_daily)}</div>
                          </div>
                          <Button size="small" danger={!isTarget} type={isTarget ? 'primary' : 'default'}
                            onClick={() => {
                              if (isTarget) { setTargetProducts([]); setFactor(100); setDecay(0); }
                              else { setTargetProducts([p.product_id]); setFactor(0); setDecay(30); }
                            }} className="ui-control">{isTarget ? '恢复' : '停此线'}</Button>
                        </div>
                      );
                    })}
                  </div>
                  {data.product_breakdown.length > 6 && (
                    <div style={{ textAlign: 'center', marginTop: 10 }}>
                      <Button size="small" type="link" onClick={() => setShowAllProducts(v => !v)} className="ui-control">
                        {showAllProducts ? '收起部分' : `全部展示（共 ${data.product_breakdown.length} 条）`}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </Card>
          )}

          <SectionHeader title="分周期预测" subtitle="悬停主数字看预测区间；情景开启后显示对比与缺口" icon={<LedgerIcon name="target" style={{ color: COLORS.primary }} />} />
          <Row gutter={[12, 12]} style={{ marginBottom: 16 }}>
            {(data?.horizons || []).map(h => (
              <Col xs={24} sm={12} lg={6} key={h.key}><ForecastCard h={h} scenarioActive={scenarioActive} /></Col>
            ))}
          </Row>

          {chartOption && (
            <Card size="small" title="周实收：历史实际 → 预测分叉" style={{ marginBottom: 12 }} className="ui-card">
              <ReactEChartsCore echarts={echarts} option={resolveChartColors(chartOption)} style={{ height: 300 }} notMerge />
            </Card>
          )}

          {/* 月度队列（默认折叠，点标题展开）：这页的主体是分周期预测与周实收，队列推演是补充视角。
              折叠时标题上仍带断档结论，重要信息不因折叠而看不见。 */}
          <Card size="small" style={{ marginBottom: 12 }} styles={{ body: cohortOpen ? undefined : { padding: 0 } }}
            title={(
              <div role="button" tabIndex={0} aria-expanded={cohortOpen}
                onClick={() => setCohortOpen((o) => !o)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCohortOpen((o) => !o); } }}
                style={{ cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {cohortOpen ? <LedgerIcon name="chevronDown" style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }} /> : <LedgerIcon name="chevronRight" style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)' }} />}
                <LedgerIcon name="monthly" style={{ color: COLORS.primary }} />
                <span>月度队列</span>
                <Tooltip title="正式口径是上面的分周期预测（日流速模型），经营预测页的 CPS 行也取它。月度队列按签约月推演生命周期价值，是另一只眼，用来交叉看新签断档对后续月份的拖累；两边数字不必相等。">
                  <Tag style={{ margin: 0 }} onClick={(e) => e.stopPropagation()}>参考视角</Tag>
                </Tooltip>
                <span style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)', fontWeight: 400 }}>按签约月推演：这个月签的人，往后每个月还会付多少</span>
                {cohort?.cohort_gap && (
                  <Tag style={{ margin: 0, color: 'var(--ink)', background: 'var(--downWash)', borderColor: 'transparent', borderLeft: '2px solid var(--down)' }}>
                    断档 {cohort.cohort_gap.anchor_month} · 新签 −{cohort.cohort_gap.drop_pct}%
                  </Tag>
                )}
                {cohort?.params && !cohortOpen && (
                  <span style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>月留存 {cohort.params.retention} · 生命周期 {cohort.params.lifetime_months ?? '—'} 月</span>
                )}
              </div>
            )} className="ui-card">
            {cohortOpen && (
              <CohortSection chartMode={chartMode}
                data={cohort} loading={cohortLoading} error={cohortError}
                onRetry={fetchCohort} overrides={overrides}
                onOverride={handleOverride} onResetOverrides={resetOverrides}
              />
            )}
          </Card>
          <div style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>
            * 预测为统计模型(续费地板+新签弹性+阻尼趋势)推演，越长周期不确定性越大；本年度等长周期请按"情景参考"看待。
          </div>
        </>
      )}

      <SurfaceModal title="AI 预测解读" open={aiVisible} onCancel={() => setAiVisible(false)} footer={<Button type="primary" onClick={() => setAiVisible(false)} className="ui-control">关闭</Button>} width={760}>
        <div style={{ fontWeight: 700, fontSize: 'var(--fs-3)', marginBottom: 6 }}>{aiInsight?.headline || '暂无结论'}</div>
        {aiInsight?.confidence_note && <p style={{ color: 'var(--dim)' }}>{aiInsight.confidence_note}</p>}
        {(aiInsight?.drivers || []).length > 0 && <Card size="small" title="关键因子" style={{ marginBottom: 12 }} className="ui-card">{aiInsight.drivers.map((d, i) => <div key={i} style={{ marginBottom: 6 }}>- <b>{d.factor}</b>：{d.reading}（{d.evidence}）</div>)}</Card>}
        {(aiInsight?.horizon_reads || []).length > 0 && <Card size="small" title="分周期解读" style={{ marginBottom: 12 }} className="ui-card">{aiInsight.horizon_reads.map((h, i) => <div key={i} style={{ marginBottom: 6 }}>- <b>{h.horizon}</b>（{h.confidence}）：{h.read}</div>)}</Card>}
        {aiInsight?.scenario_read && <Card size="small" title="情景解读" style={{ marginBottom: 12 }} className="ui-card"><div>{aiInsight.scenario_read}</div></Card>}
        {(aiInsight?.risks || []).length > 0 && <Card size="small" title="风险关注" style={{ marginBottom: 12 }} className="ui-card">{aiInsight.risks.map((r, i) => <div key={i} style={{ marginBottom: 6 }}>- [{r.level}] {r.risk}：{r.evidence ? `${r.evidence}，` : ''}{r.suggestion}</div>)}</Card>}
        {(aiInsight?.actions || []).length > 0 && <Card size="small" title="建议动作" className="ui-card">{aiInsight.actions.map((a, i) => <div key={i} style={{ marginBottom: 6 }}>- {a.owner} {a.action} {a.priority ? `（${a.priority}）` : ''}{a.watch_metric ? `｜盯：${a.watch_metric}` : ''}</div>)}</Card>}
      </SurfaceModal>
    </Spin>
  );
}

export default function CpsForecastTab(props) {
  return <ForecastPeriodBoundary kind="cps"><LiveCpsForecastTab {...props} /></ForecastPeriodBoundary>;
}
