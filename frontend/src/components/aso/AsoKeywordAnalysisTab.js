import SurfaceModal from '../ui/SurfaceModal';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Table, Select, DatePicker, Button, Empty, Spin } from 'antd';

import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { GridComponent, TooltipComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import dayjs from 'dayjs';

import { asoApi, asoBus } from '../../services/asoService';
import LedgerIcon from '../ui/LedgerIcon';
import { resolveChartColors } from '../../theme/chartColor';
import { notifyFetchError } from '../../utils/constants';

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

/**
 * 关键词优化分析
 * ------------------------------------------------------------------
 * 回答一个问题：所选区间里，这个产品的关键词排名到底动了没有、往哪动。
 *
 * 语义色（全站铁律，刻意反直觉）：排名上升是好事 → 达成红 --up；
 * 排名下降是坏事 → 落后绿 --down。rank_delta 正数即"名次变好"，
 * 因此正数画 ▲ 红、负数画 ▼ 绿，与看板/明细页的口径一致。
 */

const DEFAULT_DAYS = 7;

/** 排名变动：正=上升(好，红) / 负=下降(坏，绿) / 0=持平 / null=区间内无对照 */
function renderRankDelta(value) {
  if (value === null || value === undefined || value === '') {
    return <span style={{ color: 'var(--faint)' }} title="区间内缺少可对照的排名，无法计算变动">—</span>;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return <span style={{ color: 'var(--faint)' }}>—</span>;
  if (n > 0) return <span style={{ color: 'var(--up)', fontWeight: 600 }} title={`较区间起点上升 ${n} 位`}>▲{n}</span>;
  if (n < 0) return <span style={{ color: 'var(--down)', fontWeight: 600 }} title={`较区间起点下降 ${Math.abs(n)} 位`}>▼{Math.abs(n)}</span>;
  return <span style={{ color: 'var(--faint)' }} title="与区间起点持平">0</span>;
}

const showNum = (v) => (v === null || v === undefined || v === '' ? <span style={{ color: 'var(--faint)' }}>—</span> : v);

function AsoKeywordAnalysisTab() {
  const [products, setProducts] = useState([]);
  const [selProduct, setSelProduct] = useState(undefined);
  const [range, setRange] = useState(() => [dayjs().subtract(DEFAULT_DAYS - 1, 'day'), dayjs()]);

  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [productError, setProductError] = useState('');

  // 历史折线弹窗：每次打开都换一套数据，必须能干净地丢弃上一次的在途响应
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyKeyword, setHistoryKeyword] = useState('');
  const [historyPoints, setHistoryPoints] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [historyTarget, setHistoryTarget] = useState(null);

  // 竞态守卫：切产品/改区间连点时旧响应可能后到，只认最后一次请求
  const fetchSeq = useRef(0);
  const historySeq = useRef(0);

  useEffect(() => {
    const loadProducts = () => asoApi.getProducts()
      .then((r) => { setProductError(''); if (r.code === 0) setProducts(r.data || []); })
      .catch((error) => setProductError(notifyFetchError(error, '加载产品失败') || '加载产品失败'));
    loadProducts();
    const off = asoBus.on((event) => { if (event === 'products:changed') loadProducts(); });
    return off;
  }, []);

  // 产品是分析的必填前提：产品到位后自动选中第一个，避免打开就是一屏空态
  useEffect(() => {
    if (selProduct === undefined && products.length > 0) setSelProduct(products[0].id);
  }, [products, selProduct]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  useEffect(() => { fetchData(); }, [selProduct, range]);
  // 卸载即作废在途请求，防卸载后 setState
  useEffect(() => () => { fetchSeq.current += 1; historySeq.current += 1; }, []);
  useEffect(() => {
    const off = asoBus.on((event) => { if (event === 'daily-metrics:changed') fetchData(); });
    return off;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  }, [selProduct, range]);

  const start = range?.[0];
  const end = range?.[1];

  async function fetchData() {
    if (!selProduct || !start || !end) { setRows([]); return; }
    const my = ++fetchSeq.current;
    setLoading(true);
    setLoadError('');
    try {
      const res = await asoApi.getKeywordAnalysis({
        product_id: selProduct,
        start_date: start.format('YYYY-MM-DD'),
        end_date: end.format('YYYY-MM-DD'),
      });
      if (my !== fetchSeq.current) return;
      // 后端可能返回数组或 { rows: [] }，两种都认，少一次联调来回
      const list = Array.isArray(res?.data) ? res.data : (res?.data?.rows || []);
      if (res?.code === 0) { setRows(list); } else { setRows([]); setLoadError(res?.message || '接口返回异常'); }
    } catch (error) {
      if (my !== fetchSeq.current) return;
      setRows([]);
      setLoadError(notifyFetchError(error, '加载关键词优化分析失败') || '加载失败');
    } finally {
      if (my === fetchSeq.current) setLoading(false);
    }
  }

  const openHistory = (record) => {
    setHistoryTarget(record);
    setHistoryKeyword(record?.keyword || '');
    setHistoryPoints([]);
    setHistoryError('');
    setHistoryOpen(true);
    loadHistory(record);
  };

  async function loadHistory(record) {
    if (!record || !selProduct || !start || !end) return;
    const my = ++historySeq.current;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const res = await asoApi.getKeywordRankHistory({
        product_id: selProduct,
        keyword_id: record.keyword_id,
        start_date: start.format('YYYY-MM-DD'),
        end_date: end.format('YYYY-MM-DD'),
      });
      if (my !== historySeq.current) return;
      if (res?.code === 0) {
        setHistoryPoints(res?.data?.points || []);
        if (res?.data?.keyword) setHistoryKeyword(res.data.keyword);
      } else {
        setHistoryPoints([]);
        setHistoryError(res?.message || '接口返回异常');
      }
    } catch (error) {
      if (my !== historySeq.current) return;
      setHistoryPoints([]);
      setHistoryError(notifyFetchError(error, '加载排名历史失败') || '加载失败');
    } finally {
      if (my === historySeq.current) setHistoryLoading(false);
    }
  }

  // 关掉即作废在途请求并清空，重复打开不同关键词不会串数据
  const closeHistory = () => {
    historySeq.current += 1;
    setHistoryOpen(false);
    setHistoryLoading(false);
    setHistoryPoints([]);
    setHistoryError('');
    setHistoryKeyword('');
    setHistoryTarget(null);
  };

  const summary = useMemo(() => {
    let up = 0; let down = 0; let flat = 0;
    rows.forEach((r) => {
      const n = Number(r?.rank_delta);
      if (!Number.isFinite(n)) return;
      if (n > 0) up += 1; else if (n < 0) down += 1; else flat += 1;
    });
    return { up, down, flat };
  }, [rows]);

  const historyOption = useMemo(() => {
    if (!historyPoints.length) return null;
    const points = historyPoints;
    return {
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const idx = Array.isArray(params) ? params[0]?.dataIndex : params?.dataIndex;
          const p = points[idx];
          if (!p) return '';
          const rank = p.rank === null || p.rank === undefined ? '未覆盖' : `#${p.rank}`;
          const si = p.search_index === null || p.search_index === undefined ? '—' : p.search_index;
          const pop = p.popularity === null || p.popularity === undefined ? '—' : p.popularity;
          return `${p.date}<br/>排名：${rank}<br/>指数：${si}<br/>流行度：${pop}`;
        },
      },
      grid: { left: 56, right: 28, top: 28, bottom: 36 },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: points.map((p) => String(p.date || '').slice(5)),
      },
      yAxis: {
        type: 'value',
        // 排名越小越靠前 → 反转 Y 轴，视觉上"往上走"才等于"变好"
        inverse: true,
        scale: true,
        minInterval: 1,
        name: '排名',
        nameLocation: 'middle',
        nameGap: 36,
        nameTextStyle: { color: 'var(--faint)', fontSize: 11.5 },
      },
      series: [{
        name: '排名',
        type: 'line',
        // 缺数据的那天 rank 为 null，折线必须断开，不能假装连续
        connectNulls: false,
        data: points.map((p) => (p.rank === null || p.rank === undefined ? null : Number(p.rank))),
        symbol: 'circle',
        symbolSize: 6,
        lineStyle: { width: 2.4, color: 'var(--up)' },
        itemStyle: { color: 'var(--up)' },
      }],
    };
  }, [historyPoints]);

  const columns = [
    { title: '关键词', dataIndex: 'keyword', width: 180, fixed: 'left', render: (v) => v || '—' },
    {
      title: '排名',
      dataIndex: 'rank',
      width: 100,
      sorter: (a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity),
      render: (v, r) => (
        <span
          style={{ fontWeight: 600 }}
          title={r.start_rank != null || r.end_rank != null ? `区间起点 ${r.start_rank ?? '—'} → 终点 ${r.end_rank ?? '—'}` : undefined}
        >{showNum(v)}</span>
      ),
    },
    {
      title: '排名变动',
      dataIndex: 'rank_delta',
      width: 110,
      sorter: (a, b) => (Number(a.rank_delta) || 0) - (Number(b.rank_delta) || 0),
      render: (v) => renderRankDelta(v),
    },
    { title: '指数', dataIndex: 'search_index', width: 100, render: (v) => showNum(v) },
    { title: '流行度', dataIndex: 'popularity', width: 100, render: (v) => showNum(v) },
    {
      title: '历史',
      key: 'history',
      width: 80,
      fixed: 'right',
      render: (_, r) => (
        <Button
          className={["icon-action", 'ui-control'].filter(Boolean).join(' ')}
          size="small"
          aria-label={`查看「${r.keyword || ''}」的排名走势`}
          title="查看区间内排名走势"
          icon={<LedgerIcon name="history" />}
          onClick={() => openHistory(r)}
        />
      ),
    },
  ];

  // 故障绝不画成"暂无数据"：接口挂了就说清楚挂了，并给一个重试出口
  const failure = loadError || productError;
  const emptyText = failure
    ? (
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${failure}。这不是"没有数据"，请重试。`}>
        <Button onClick={fetchData} className="ui-control">重新加载</Button>
      </Empty>
    )
    : !selProduct
      ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="请先选择要分析的产品" />
      : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选区间内没有关键词数据，可换个日期区间或先导入日报" />;

  return (
    <div className="ui-page-asokeywordanalysistab">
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
        {!failure && rows.length > 0 && (
          <span style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>
            共 {rows.length} 词 ·{' '}
            <span style={{ color: 'var(--up)' }}>上升 {summary.up}</span> ·{' '}
            <span style={{ color: 'var(--down)' }}>下降 {summary.down}</span> ·{' '}
            持平 {summary.flat}
          </span>
        )}
      </div>

      <Table
        columns={columns}
        dataSource={rows}
        rowKey={(r) => r.keyword_id ?? r.keyword}
        loading={loading}
        size="small"
        scroll={{ x: 760 }}
        pagination={{ pageSize: 20, showSizeChanger: false }}
        locale={{ emptyText }}
       className="ui-table"/>

      <SurfaceModal
        title={`排名走势 · ${historyKeyword || historyTarget?.keyword || '关键词'}`}
        open={historyOpen}
        onCancel={closeHistory}
        footer={<Button type="primary" onClick={closeHistory} className="ui-control">关闭</Button>}
        width={760}
        destroyOnHidden
      >
        <div style={{ fontSize: 'var(--fs-5)', color: 'var(--faint)', marginBottom: 8 }}>
          {start && end ? `${start.format('YYYY-MM-DD')} 至 ${end.format('YYYY-MM-DD')} · 纵轴已反转，线往上走＝排名变好` : ''}
        </div>
        {historyLoading ? (
          <div style={{ padding: 40, textAlign: 'center' }}><Spin /></div>
        ) : historyError ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={`${historyError}。这不是"没有数据"，请重试。`}>
            <Button onClick={() => loadHistory(historyTarget)} className="ui-control">重新加载</Button>
          </Empty>
        ) : historyOption ? (
          <ReactEChartsCore echarts={echarts} option={resolveChartColors(historyOption)} style={{ height: 320 }} notMerge />
        ) : (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该关键词在所选区间内没有排名记录" />
        )}
      </SurfaceModal>
    </div>
  );
}

export default AsoKeywordAnalysisTab;
