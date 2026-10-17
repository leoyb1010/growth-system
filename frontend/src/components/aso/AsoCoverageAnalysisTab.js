import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Table, Select, DatePicker, Button, Empty, Spin } from 'antd';

import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import dayjs from 'dayjs';

import { asoApi, asoBus } from '../../services/asoService';
import LedgerIcon from '../ui/LedgerIcon';
import SectionHeader from '../ui/SectionHeader';
import { resolveChartColors } from '../../theme/chartColor';
import { notifyFetchError } from '../../utils/constants';

echarts.use([LineChart, GridComponent, TooltipComponent, LegendComponent, CanvasRenderer]);

/**
 * 关键词覆盖分析
 * ------------------------------------------------------------------
 * 两块内容：区间首尾两天的覆盖结构对照（变动明细），以及逐日的覆盖趋势曲线。
 *
 * 语义色（全站铁律）：覆盖数增加＝好＝达成红 --up；减少＝坏＝落后绿 --down。
 * 趋势曲线用同一红色系的深浅表达档位收紧程度（T1 最深），总覆盖用中性石墨，
 * 不引入第三种色相。
 */

const DEFAULT_DAYS = 14;

/** 覆盖维度：与后端 compare/detail 的字段名一一对应 */
const DIMS = [
  { key: 'covered', label: '覆盖数' },
  { key: 't1', label: 'T1' },
  { key: 't3', label: 'T3' },
  { key: 't10', label: 'T10' },
  { key: 'total', label: '总数' },
];

const showNum = (v) => (v === null || v === undefined || v === '' ? <span style={{ color: 'var(--faint)' }}>—</span> : v);

/** 变化量：正=增加(好，红) / 负=减少(坏，绿) / 0=持平 / null=无对照 */
function renderDelta(value) {
  if (value === null || value === undefined || value === '') {
    return <span style={{ color: 'var(--faint)' }} title="缺少可对照的数据">—</span>;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return <span style={{ color: 'var(--faint)' }}>—</span>;
  if (n > 0) return <span style={{ color: 'var(--up)', fontWeight: 600 }} title={`较对比日期增加 ${n}`}>▲{n}</span>;
  if (n < 0) return <span style={{ color: 'var(--down)', fontWeight: 600 }} title={`较对比日期减少 ${Math.abs(n)}`}>▼{Math.abs(n)}</span>;
  return <span style={{ color: 'var(--faint)' }} title="与对比日期持平">0</span>;
}

const toNum = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

function AsoCoverageAnalysisTab() {
  const [products, setProducts] = useState([]);
  const [selProduct, setSelProduct] = useState(undefined);
  const [range, setRange] = useState(() => [dayjs().subtract(DEFAULT_DAYS - 1, 'day'), dayjs()]);

  const [detail, setDetail] = useState([]);
  const [compare, setCompare] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [productError, setProductError] = useState('');

  // 竞态守卫：切产品/改区间连点时旧响应可能后到，只认最后一次请求
  const fetchSeq = useRef(0);

  useEffect(() => {
    const loadProducts = () => asoApi.getProducts()
      .then((r) => { setProductError(''); if (r.code === 0) setProducts(r.data || []); })
      .catch((error) => setProductError(notifyFetchError(error, '加载产品失败') || '加载产品失败'));
    loadProducts();
    const off = asoBus.on((event) => { if (event === 'products:changed') loadProducts(); });
    return off;
  }, []);

  // 覆盖分析必须落到具体产品上：产品到位后自动选中第一个
  useEffect(() => {
    if (selProduct === undefined && products.length > 0) setSelProduct(products[0].id);
  }, [products, selProduct]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  useEffect(() => { fetchData(); }, [selProduct, range]);
  // 卸载即作废在途请求，防卸载后 setState
  useEffect(() => () => { fetchSeq.current += 1; }, []);
  useEffect(() => {
    const off = asoBus.on((event) => { if (event === 'daily-metrics:changed') fetchData(); });
    return off;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  }, [selProduct, range]);

  const start = range?.[0];
  const end = range?.[1];

  async function fetchData() {
    if (!selProduct || !start || !end) { setDetail([]); setCompare(null); return; }
    const my = ++fetchSeq.current;
    setLoading(true);
    setLoadError('');
    try {
      const res = await asoApi.getCoverageAnalysis({
        product_id: selProduct,
        start_date: start.format('YYYY-MM-DD'),
        end_date: end.format('YYYY-MM-DD'),
      });
      if (my !== fetchSeq.current) return;
      if (res?.code === 0) {
        setDetail(Array.isArray(res?.data?.detail) ? res.data.detail : []);
        setCompare(res?.data?.compare || null);
      } else {
        setDetail([]);
        setCompare(null);
        setLoadError(res?.message || '接口返回异常');
      }
    } catch (error) {
      if (my !== fetchSeq.current) return;
      setDetail([]);
      setCompare(null);
      setLoadError(notifyFetchError(error, '加载关键词覆盖分析失败') || '加载失败');
    } finally {
      if (my === fetchSeq.current) setLoading(false);
    }
  }

  const failure = loadError || productError;

  const startLabel = compare?.start?.date || (start ? start.format('YYYY-MM-DD') : '');
  const endLabel = compare?.end?.date || (end ? end.format('YYYY-MM-DD') : '');

  const compareRows = useMemo(() => {
    if (!compare) return [];
    return DIMS.map((d) => ({
      key: d.key,
      dim: d.label,
      startValue: compare?.start?.[d.key],
      endValue: compare?.end?.[d.key],
      delta: compare?.delta?.[d.key],
    }));
  }, [compare]);

  const compareColumns = [
    { title: '维度', dataIndex: 'dim', width: 120, fixed: 'left' },
    { title: `对比日期 ${startLabel}`, dataIndex: 'startValue', width: 160, render: (v) => showNum(v) },
    { title: `所选日期 ${endLabel}`, dataIndex: 'endValue', width: 160, render: (v) => <span style={{ fontWeight: 600 }}>{showNum(v)}</span> },
    { title: '变化', dataIndex: 'delta', width: 120, render: (v) => renderDelta(v) },
  ];

  const trendOption = useMemo(() => {
    if (!detail.length) return null;
    const dates = detail.map((d) => String(d.date || '').slice(5));
    // 覆盖数量级远大于 T1/T3/T10，共用一根轴会把三条档位线压成贴底的直线，
    // 因此左轴给覆盖数、右轴给档位词数，两边都能看出形状。
    const line = (name, key, axisIndex, color, symbol) => ({
      name,
      type: 'line',
      yAxisIndex: axisIndex,
      connectNulls: false,
      symbol,
      symbolSize: 5,
      data: detail.map((d) => toNum(d[key])),
      lineStyle: { width: 2.2, color },
      itemStyle: { color },
    });
    return {
      tooltip: { trigger: 'axis' },
      legend: { bottom: 0, data: ['覆盖数', 'T1', 'T3', 'T10'] },
      grid: { left: 58, right: 58, top: 26, bottom: 44 },
      xAxis: { type: 'category', boundaryGap: false, data: dates },
      yAxis: [
        { type: 'value', name: '覆盖数', minInterval: 1, nameTextStyle: { color: 'var(--faint)', fontSize: 11.5 } },
        { type: 'value', name: 'T1/T3/T10', minInterval: 1, nameTextStyle: { color: 'var(--faint)', fontSize: 11.5 }, splitLine: { show: false } },
      ],
      series: [
        line('覆盖数', 'covered', 0, 'var(--graphite)', 'circle'),
        line('T1', 't1', 1, 'var(--up-900)', 'diamond'),
        line('T3', 't3', 1, 'var(--up)', 'rect'),
        line('T10', 't10', 1, 'var(--upSoft)', 'triangle'),
      ],
    };
  }, [detail]);

  const errorBlock = (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${failure}。这不是"没有数据"，请重试。`} style={{ padding: 32 }}>
      <Button onClick={fetchData} className="ui-control">重新加载</Button>
    </Empty>
  );

  return (
    <div className="ui-page-asocoverageanalysistab">
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 16 }}>
        <Select
          placeholder="选择产品"
          value={selProduct}
          onChange={setSelProduct}
          style={{ width: 180 }}
         className="ui-field">
          {products.map((p) => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}
        </Select>
        <DatePicker.RangePicker
          value={range}
          allowClear={false}
          onChange={(v) => { if (v && v[0] && v[1]) setRange(v); }}
          presets={[
            { label: '近 7 天', value: [dayjs().subtract(6, 'day'), dayjs()] },
            { label: '近 14 天', value: [dayjs().subtract(13, 'day'), dayjs()] },
            { label: '近 30 天', value: [dayjs().subtract(29, 'day'), dayjs()] },
          ]}
         className="ui-field"/>
        <Button icon={<LedgerIcon name="refresh" />} onClick={fetchData} loading={loading} className="ui-control">刷新</Button>
      </div>

      {failure ? errorBlock : (
        <Spin spinning={loading}>
          <SectionHeader
            icon={<LedgerIcon name="table" />}
            title="关键词变动明细"
            subtitle={startLabel && endLabel ? `${endLabel}（所选日期） 对比 ${startLabel}（区间起点）` : '选择产品与日期区间后展示'}
          />
          <Table
            columns={compareColumns}
            dataSource={compareRows}
            rowKey="key"
            size="small"
            pagination={false}
            scroll={{ x: 560 }}
            locale={{
              emptyText: !selProduct
                ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请先选择要分析的产品" />
                : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选区间内没有覆盖对照数据，可换个日期区间或先在「关键词覆盖」录入" />,
            }}
           className="ui-table"/>

          <div style={{ marginTop: 24 }}>
            <SectionHeader
              icon={<LedgerIcon name="fund" />}
              title="覆盖趋势"
              subtitle="逐日覆盖数与 T1 / T3 / T10 档位词数；缺数据的那天折线断开，不做插值"
            />
            {trendOption ? (
              <div style={{ background: 'var(--panel)', border: '1px solid var(--line)', padding: 8 }}>
                <ReactEChartsCore echarts={echarts} option={resolveChartColors(trendOption)} style={{ height: 300 }} notMerge />
              </div>
            ) : (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={selProduct ? '所选区间内没有逐日覆盖数据' : '请先选择要分析的产品'}
                style={{ padding: 32 }}
              />
            )}
          </div>
        </Spin>
      )}
    </div>
  );
}

export default AsoCoverageAnalysisTab;
