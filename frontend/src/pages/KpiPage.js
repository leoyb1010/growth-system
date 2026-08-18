import React, { useEffect, useState, useMemo } from 'react';
import { Card, Row, Col, Button, Modal, Form, Input, InputNumber, Select, message, Tag, Progress, Drawer, Descriptions, Table, Tabs, Popconfirm, Empty } from 'antd';
import { PlusOutlined, EditOutlined, DeleteOutlined, EyeOutlined, FundOutlined, RiseOutlined, DollarOutlined, TeamOutlined } from '@ant-design/icons';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import { BarChart, GaugeChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent, TitleComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
// 按需引入：本页用柱状图 + 仪表盘，避免全量 echarts 打进 entry。
echarts.use([BarChart, GaugeChart, GridComponent, TooltipComponent, LegendComponent, TitleComponent, CanvasRenderer]);
import { api, useAuth } from '../hooks/useAuth';
import PageHeader from '../components/ui/PageHeader';
import PanelCard from '../components/ui/PanelCard';
import PerformancePage from './PerformancePage';
import DepartmentSelect from '../components/DepartmentSelect';
import { resolveChartColors } from '../theme/chartColor';
import QuarterCards from '../components/ui/QuarterCards';
import KpiTable from '../components/ui/KpiTable';

const { Option } = Select;

function KpiPage() {
  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  const [detailRecord, setDetailRecord] = useState(null);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [form] = Form.useForm();
  const { isAdmin, isDeptManager, user } = useAuth();

  const now = new Date();
  const currentQuarter = now.getMonth() < 3 ? 'Q1' : now.getMonth() < 6 ? 'Q2' : now.getMonth() < 9 ? 'Q3' : 'Q4';
  const [filters, setFilters] = useState({ quarter: currentQuarter, year: now.getFullYear() });
  const [performances, setPerformances] = useState([]);
  const [mainTab, setMainTab] = useState('kpi');
  const [annualKpis, setAnnualKpis] = useState([]);
  const [annualModalVisible, setAnnualModalVisible] = useState(false);
  const [annualForm] = Form.useForm();
  // 预测收官微标签：dept_id||indicator_name → { close, confidence }（仅当前季度视图展示）
  const [forecastMap, setForecastMap] = useState(null);

  useEffect(() => {
    let alive = true;
    api.post('/dashboard/forecast', { factors: {} })
      .then((res) => {
        if (!alive || res.code !== 0) return;
        const map = {};
        (res.data?.dept_groups || []).forEach((g) => {
          (g.indicators || []).forEach((ind) => {
            map[`${g.dept_id}||${ind.name}`] = { close: ind.current_quarter_close, confidence: ind.confidence };
          });
        });
        setForecastMap(map);
      })
      .catch(() => { /* 预测失败静默，不影响指标页主流程 */ });
    return () => { alive = false; };
  }, []);

  // 「较上周」取自指标历史回放（audit_logs），不是周报快照
  const [wowMap, setWowMap] = useState({});
  useEffect(() => {
    let alive = true;
    api.get('/kpis/weekly-delta', { params: { quarter: filters.quarter, year: filters.year } })
      .then((res) => { if (alive && res.code === 0) setWowMap(res.data?.deltas || {}); })
      .catch(() => { /* 取不到就整列显示「—」，不编造 */ });
    return () => { alive = false; };
  }, [filters.quarter, filters.year]);

  useEffect(() => { fetchData(); fetchPerformances(); }, [filters]);

  // 年度指标数据在切换Tab时加载
  useEffect(() => {
    if (mainTab === 'annual') fetchAnnualKpis();
  }, [mainTab]);

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await api.get('/kpis', { params: filters });
      if (res.code === 0) setData(res.data);
    } catch (err) {
      message.error('获取数据失败');
    } finally {
      setLoading(false);
    }
  };

  const fetchPerformances = async () => {
    try {
      const res = await api.get('/performances');
      if (res.code === 0) setPerformances(res.data);
    } catch (err) { /* 静默处理 */ }
  };

  const fetchAnnualKpis = async () => {
    try {
      const res = await api.get('/kpis', { params: { year: filters.year } });
      if (res.code === 0) setAnnualKpis(res.data);
    } catch (err) { /* 静默处理 */ }
  };

  // 年度指标录入：一次性创建 Q1-Q4 四条记录
  const handleAnnualSubmit = async (values) => {
    try {
      const { dept_id, indicator_name, unit, q1_target, q2_target, q3_target, q4_target, q1_actual, q2_actual, q3_actual, q4_actual } = values;
      const quarters = ['Q1', 'Q2', 'Q3', 'Q4'];
      const targets = [q1_target || 0, q2_target || 0, q3_target || 0, q4_target || 0];
      const actuals = [q1_actual || 0, q2_actual || 0, q3_actual || 0, q4_actual || 0];

      for (let i = 0; i < 4; i++) {
        await api.post('/kpis', {
          dept_id,
          quarter: quarters[i],
          year: filters.year,
          indicator_name,
          target: targets[i],
          actual: actuals[i],
          unit: unit || '万元',
        });
      }
      message.success('年度指标创建成功（Q1-Q4）');
      setAnnualModalVisible(false);
      annualForm.resetFields();
      fetchAnnualKpis();
    } catch (err) {
      message.error(err?.message || '年度指标创建失败');
    }
  };

  const handleSubmit = async (values) => {
    try {
      const payload = { ...values, year: values.year || new Date().getFullYear() };
      if (editingRecord) { await api.put(`/kpis/${editingRecord.id}`, payload); message.success('更新成功'); }
      else { await api.post('/kpis', payload); message.success('创建成功'); }
      setModalVisible(false); setEditingRecord(null); form.resetFields(); fetchData();
    } catch (err) { message.error(err?.message || '操作失败'); }
  };

  const handleEdit = (record) => {
    setEditingRecord(record);
    form.setFieldsValue(record);
    setModalVisible(true);
  };

  const handleDelete = async (id) => {
    try { await api.delete(`/kpis/${id}`); message.success('删除成功'); fetchData(); }
    catch (err) { message.error(err?.message || '删除失败'); }
  };

  const showDetail = (record) => { setDetailRecord(record); setDrawerVisible(true); };

  // 完成率达成配色（中国惯例 红达标/绿未达标）：达标(好)=红，接近=黄，落后=绿
  const getCompletionColor = (rate, timeProgress) => {
    if (timeProgress !== undefined && timeProgress !== null) {
      // 基于时间进度判断颜色
      if (rate >= timeProgress + 5) return 'var(--up)';
      if (rate >= timeProgress - 5) return 'var(--downSoft)';
      return 'var(--down)';
    }
    // 降级：无时间进度时用硬阈值
    if (rate >= 90) return 'var(--up)';
    if (rate >= 60) return 'var(--downSoft)';
    return 'var(--down)';
  };

  // ===== 明细表与四季度卡的数据（方案 §4.5）=====
  // 时间进度：季度视图看本季，用于完成率条上的刻度与「节奏」列
  const quarterTimeProgress = useMemo(() => {
    const qIdx = { Q1: 0, Q2: 1, Q3: 2, Q4: 3 }[filters.quarter];
    if (qIdx == null) return null;
    const y = filters.year;
    const start = new Date(y, qIdx * 3, 1);
    const end = new Date(y, qIdx * 3 + 3, 1);
    const now = new Date();
    if (now <= start) return 0;
    if (now >= end) return 100;
    return ((now - start) / (end - start)) * 100;
  }, [filters.quarter, filters.year]);

  const kpiRows = useMemo(() => data.map((item) => ({
    key: item.id,
    name: item.indicator_name,
    dept: item.Department?.name || '—',
    target: Number(item.target) || 0,
    actual: Number(item.actual) || 0,
    wow: wowMap[item.id] ?? null,
    _raw: item,
  })), [data, wowMap]);

  // 合计行：目标与实际直接求和。注意这是"本视图内所有行"的合计，
  // 与首页的「部门 GMV 总计」不是同一个口径（后者只算指定部门 + 指定拆分行）。
  const kpiSummary = useMemo(() => {
    if (!kpiRows.length) return null;
    return {
      name: '本视图合计',
      target: kpiRows.reduce((s2, r) => s2 + r.target, 0),
      actual: kpiRows.reduce((s2, r) => s2 + r.actual, 0),
      wow: kpiRows.some((r) => r.wow != null)
        ? kpiRows.reduce((s2, r) => s2 + (r.wow || 0), 0) : null,
    };
  }, [kpiRows]);

  // 四季度卡：同年四个季度的目标/实际，当前季带时间进度刻度
  const [quarterCards, setQuarterCards] = useState([]);
  useEffect(() => {
    let alive = true;
    const now2 = new Date();
    const curQ = `Q${Math.ceil((now2.getMonth() + 1) / 3)}`;
    Promise.all(['Q1', 'Q2', 'Q3', 'Q4'].map((q) =>
      api.get('/kpis', { params: { quarter: q, year: filters.year } })
        .then((res) => ({ q, rows: res.code === 0 ? (res.data || []) : [] }))
        .catch(() => ({ q, rows: [] }))))
      .then((all) => {
        if (!alive) return;
        setQuarterCards(all.map(({ q, rows }) => ({
          quarter: q,
          target: rows.reduce((x, r) => x + (Number(r.target) || 0), 0),
          actual: rows.reduce((x, r) => x + (Number(r.actual) || 0), 0),
          is_current: q === curQ && filters.year === now2.getFullYear(),
          time_progress: q === curQ ? quarterTimeProgress : null,
        })));
      });
    return () => { alive = false; };
  }, [filters.year, quarterTimeProgress]);

  // 按部门和指标分组
  const grouped = {};
  data.forEach(item => {
    const dept = item.Department?.name || '未知';
    if (!grouped[dept]) grouped[dept] = [];
    grouped[dept].push(item);
  });

  // 指标卡片颜色
  const indicatorColors = {
    'GMV': { color: 'var(--up)', gradient: 'var(--up)', icon: <FundOutlined /> },
    '净利润': { color: 'var(--graphite)', gradient: 'var(--graphite)', icon: <DollarOutlined /> },
    '新客数': { color: 'var(--graphite)', gradient: 'var(--graphite)', icon: <TeamOutlined /> },
    '客单价': { color: 'var(--graphite)', gradient: 'var(--graphite)', icon: <RiseOutlined /> },
  };
  const defaultColor = { color: 'var(--downSoft)', gradient: 'var(--downSoft)', icon: <FundOutlined /> };

  // 按指标名分组生成独立柱状图
  const getBarOptionByIndicator = (indicatorName, items) => {
    const cfg = indicatorColors[indicatorName] || defaultColor;
    const unit = items[0]?.unit || '';
    return {
      title: {
        text: `${indicatorName} · 目标 vs 实际`,
        left: 'center',
        textStyle: { fontSize: 14, fontWeight: 600 },
      },
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          let s = `${params[0].axisValue}<br/>`;
          params.forEach(p => {
            s += `${p.marker}${p.seriesName}: ${Number(p.value).toLocaleString(undefined, { maximumFractionDigits: 0 })} ${unit}<br/>`;
          });
          return s;
        },
      },
      legend: { data: ['目标', '实际'], bottom: 0, textStyle: { fontSize: 11 } },
      grid: { left: 50, right: 16, top: 40, bottom: 36 },
      xAxis: {
        type: 'category',
        data: items.map(d => d.Department?.name || '-'),
        axisLabel: { fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        name: unit,
        nameTextStyle: { fontSize: 11 },
        axisLabel: { fontSize: 11 },
      },
      series: [
        {
          name: '目标',
          type: 'bar',
          data: items.map(d => parseFloat(d.target)),
          itemStyle: { color: 'var(--faint)', borderRadius: [4, 4, 0, 0] },
          barWidth: '30%',
          barGap: '20%',
        },
        {
          name: '实际',
          type: 'bar',
          data: items.map(d => parseFloat(d.actual)),
          itemStyle: {
            color: (params) => getCompletionColor(items[params.dataIndex]?.completion_rate || 0, items[params.dataIndex]?.time_progress),
            borderRadius: [4, 4, 0, 0],
          },
          barWidth: '30%',
        },
      ],
    };
  };

  // 按指标名分组
  const indicatorGroups = {};
  data.forEach(item => {
    const name = item.indicator_name;
    if (!indicatorGroups[name]) indicatorGroups[name] = [];
    indicatorGroups[name].push(item);
  });

  // 单个指标仪表盘配置
  const getGaugeOption = (item) => ({
    series: [{
      type: 'gauge',
      center: ['50%', '55%'],
      radius: '85%',
      startAngle: 200,
      endAngle: -20,
      min: 0,
      max: 120,
      detail: {
        formatter: '{value}%',
        fontSize: 18,
        fontWeight: 700,
        color: getCompletionColor(item.completion_rate, item.time_progress),
        offsetCenter: [0, '72%'],
      },
      data: [{ value: item.completion_rate }],
      axisLine: {
        lineStyle: {
          width: 10,
          color: [[0.6, 'var(--down)'], [0.8, 'var(--downSoft)'], [1, 'var(--up)']],
        }
      },
      pointer: { width: 4, length: '60%' },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: { show: false },
      title: { show: false },
    }]
  });

  return (
    <div className="app-page">
      <PageHeader help="kpi" title="指标与目标" subtitle="核心指标 + 业务线业绩统一管理中心" />
      <Tabs
        activeKey={mainTab}
        onChange={setMainTab}
        style={{ marginBottom: 16 }}
        items={[
          { key: 'kpi', label: '核心指标' },
          { key: 'annual', label: '年度指标' },
          { key: 'performance', label: '业务线业绩' },
        ]}
      />
      {mainTab === 'performance' ? <PerformancePage /> : mainTab === 'annual' ? (
      <>
      <Card className="surface-card" styles={{ body: { padding: '12px 16px' } }} style={{ marginBottom: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0 }}>年度指标汇总</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <InputNumber value={filters.year} onChange={(v) => setFilters({ ...filters, year: v })} style={{ width: 100 }} />
          {isDeptManager && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => { annualForm.resetFields(); setAnnualModalVisible(true); }}>
              新增年度指标
            </Button>
          )}
        </div>
      </div>
      </Card>

      {/* 按部门和指标名分组，全年累计 */}
      {(() => {
        // 按部门+指标名聚合
        const grouped = {};
        annualKpis.forEach(item => {
          const key = `${item.Department?.name || '未知'}_${item.indicator_name}`;
          if (!grouped[key]) grouped[key] = { dept: item.Department?.name || '未知', indicator: item.indicator_name, unit: item.unit, quarters: {}, totalTarget: 0, totalActual: 0 };
          grouped[key].quarters[item.quarter] = { target: parseFloat(item.target), actual: parseFloat(item.actual), completion_rate: item.completion_rate };
          grouped[key].totalTarget += parseFloat(item.target);
          grouped[key].totalActual += parseFloat(item.actual);
        });

        const items = Object.values(grouped);
        if (items.length === 0) return <Empty description="暂无年度指标数据" />;

        return (
          <Row gutter={[16, 16]}>
            {items.map((item, idx) => {
              const totalRate = item.totalTarget > 0 ? parseFloat(((item.totalActual / item.totalTarget) * 100).toFixed(2)) : 0;
              // 年度时间进度
              const yearTP = ((new Date().getMonth() * 30 + new Date().getDate()) / 365 * 100).toFixed(2);
              const tpNum = parseFloat(yearTP);
              const statusColor = getCompletionColor(totalRate, tpNum);
              const statusLabel = totalRate >= tpNum + 5 ? '超前' : totalRate >= tpNum - 5 ? '正常' : '落后';
              return (
                <Col xs={24} sm={12} lg={8} key={idx}>
                  <Card className="surface-card" style={{ borderRadius: 0, height: '100%' }} styles={{ body: { padding: 20 } }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                      <div>
                        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)' }}>{item.indicator}</div>
                        <div style={{ fontSize: 12, color: 'var(--dim)' }}>{item.dept}</div>
                      </div>
                      <Tag color={totalRate >= tpNum + 5 ? 'var(--up)' : totalRate >= tpNum - 5 ? 'var(--downSoft)' : 'var(--down)'}>{statusLabel} {totalRate}%</Tag>
                    </div>
                    <Progress percent={Math.min(totalRate, 100)} strokeColor={statusColor} trailColor="var(--sunk)" showInfo={false} size={[undefined, 8]} style={{ marginBottom: 12 }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--dim)', marginBottom: 8 }}>
                      <span>全年目标 {Number(item.totalTarget).toLocaleString(undefined, { maximumFractionDigits: 0 })} {item.unit}</span>
                      <span>全年完成 {Number(item.totalActual).toLocaleString(undefined, { maximumFractionDigits: 0 })} {item.unit}</span>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 6 }}>
                      {['Q1', 'Q2', 'Q3', 'Q4'].map(q => {
                        const qd = item.quarters[q];
                        return (
                          <div key={q} style={{ textAlign: 'center', background: 'var(--sunk)', borderRadius: 0, padding: '6px 4px' }}>
                            <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--ink)' }}>{q}</div>
                            <div style={{ fontSize: 12, fontWeight: 700, color: qd ? getCompletionColor(qd.completion_rate) : 'var(--line)' }}>
                              {qd ? `${qd.completion_rate}%` : '-'}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </Card>
                </Col>
              );
            })}
          </Row>
        );
      })()}
      </>
      ) : (
      <>
      <Card className="surface-card" styles={{ body: { padding: '12px 16px' } }} style={{ marginBottom: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h2 style={{ margin: 0 }}>核心指标管理</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <Select value={filters.quarter} onChange={(v) => setFilters({ ...filters, quarter: v })} style={{ width: 100 }}>
            <Option value="Q1">Q1</Option><Option value="Q2">Q2</Option><Option value="Q3">Q3</Option><Option value="Q4">Q4</Option>
          </Select>
          <InputNumber value={filters.year} onChange={(v) => setFilters({ ...filters, year: v })} style={{ width: 100 }} />
          {isDeptManager && (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => { setEditingRecord(null); form.resetFields(); setModalVisible(true); }}>
              新增指标
            </Button>
          )}
        </div>
      </div>
      </Card>

      {/* 四季度卡（方案 §4.5 顶部） */}
      <QuarterCards items={quarterCards} unit="万元" />

      {/* 指标明细表：单位提到列名，完成率条带时间进度刻度 */}
      {kpiRows.length === 0 ? (
        <Empty description="暂无指标数据，请先录入" />
      ) : (
        <KpiTable
          rows={kpiRows}
          summary={kpiSummary}
          timeProgress={quarterTimeProgress}
          unit="万"
          onRow={(r) => showDetail(r._raw)}
        />
      )}

      {/* 详情抽屉 */}
      <Drawer
        title={detailRecord ? `${detailRecord.Department?.name} · ${detailRecord.indicator_name}` : '指标详情'}
        open={drawerVisible}
        onClose={() => { setDrawerVisible(false); setDetailRecord(null); }}
        width={480}
        extra={isDeptManager && detailRecord ? (
          <Button type="primary" icon={<EditOutlined />} onClick={() => { setDrawerVisible(false); handleEdit(detailRecord); }}>编辑</Button>
        ) : null}
      >
        {detailRecord && (
          <div>
            <div style={{ textAlign: 'center', marginBottom: 24 }}>
              <Progress
                type="dashboard"
                percent={Math.min(detailRecord.completion_rate, 100)}
                strokeColor={getCompletionColor(detailRecord.completion_rate, detailRecord.time_progress)}
                format={() => `${detailRecord.completion_rate}%`}
                size={160}
              />
              <div style={{ marginTop: 12, fontSize: 16, fontWeight: 600, color: getCompletionColor(detailRecord.completion_rate, detailRecord.time_progress) }}>
                {detailRecord.progress_label === '超前' ? '✓ 超前于时间进度' : detailRecord.progress_label === '正常' ? '与时间进度持平' : '落后于时间进度'}
              </div>
            </div>
            <Descriptions column={1} bordered size="small" styles={{ label: { fontWeight: 600, background: 'var(--sunk)', width: 100 } }}>
              <Descriptions.Item label="部门">{detailRecord.Department?.name}</Descriptions.Item>
              <Descriptions.Item label="指标">{detailRecord.indicator_name}</Descriptions.Item>
              <Descriptions.Item label="季度">{detailRecord.quarter}</Descriptions.Item>
              <Descriptions.Item label="目标值">{Number(detailRecord.target).toLocaleString(undefined, { maximumFractionDigits: 0 })} {detailRecord.unit}</Descriptions.Item>
              <Descriptions.Item label="完成值">{Number(detailRecord.actual).toLocaleString(undefined, { maximumFractionDigits: 0 })} {detailRecord.unit}</Descriptions.Item>
              <Descriptions.Item label="差距">{(parseFloat(detailRecord.actual) - parseFloat(detailRecord.target)).toLocaleString(undefined, { maximumFractionDigits: 0 })} {detailRecord.unit}</Descriptions.Item>
              <Descriptions.Item label="完成率">
                <span style={{ color: getCompletionColor(detailRecord.completion_rate), fontWeight: 600 }}>{detailRecord.completion_rate}%</span>
              </Descriptions.Item>
            </Descriptions>
          </div>
        )}
      </Drawer>

      {/* 编辑弹窗 */}
      <Modal
        title={editingRecord ? '编辑指标' : '新增指标'}
        open={modalVisible}
        onOk={() => form.submit()}
        onCancel={() => { setModalVisible(false); setEditingRecord(null); }}
      >
        <Form form={form} onFinish={handleSubmit} layout="vertical">
          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                <DepartmentSelect />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="quarter" label="季度" rules={[{ required: true }]} initialValue={currentQuarter}>
                <Select><Option value="Q1">Q1</Option><Option value="Q2">Q2</Option><Option value="Q3">Q3</Option><Option value="Q4">Q4</Option></Select>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="year" label="年份" initialValue={now.getFullYear()}>
                <InputNumber min={2020} max={2030} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="indicator_name" label="指标名" rules={[{ required: true }]}>
            <Input placeholder="如：GMV、净利润" />
          </Form.Item>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="target" label="目标值" rules={[{ required: true }]}>
                <InputNumber style={{ width: '100%' }} placeholder="目标值" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="actual" label="完成值" rules={[{ required: true }]}>
                <InputNumber style={{ width: '100%' }} placeholder="完成值" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="unit" label="单位" initialValue="万元">
            <Input placeholder="如：万元、个、%" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 年度指标录入弹窗 */}
      <Modal
        title="新增年度指标"
        open={annualModalVisible}
        onOk={() => annualForm.submit()}
        onCancel={() => { setAnnualModalVisible(false); annualForm.resetFields(); }}
        width={640}
      >
        <Form form={annualForm} onFinish={handleAnnualSubmit} layout="vertical">
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="dept_id" label="部门" rules={[{ required: true }]} initialValue={1}>
                <DepartmentSelect />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="indicator_name" label="指标名" rules={[{ required: true }]}>
                <Input placeholder="如：GMV、净利润" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="unit" label="单位" initialValue="万元">
            <Input placeholder="如：万元、个、%" />
          </Form.Item>
          <div style={{ marginBottom: 12, fontSize: 13, color: 'var(--dim)', fontWeight: 600 }}>各季度目标与完成值</div>
          {['Q1', 'Q2', 'Q3', 'Q4'].map(q => (
            <Row gutter={16} key={q} style={{ marginBottom: 4 }}>
              <Col span={4} style={{ lineHeight: '32px', fontWeight: 600, textAlign: 'center' }}>{q}</Col>
              <Col span={10}>
                <Form.Item name={`${q.toLowerCase()}_target`} label="目标" style={{ marginBottom: 8 }}>
                  <InputNumber style={{ width: '100%' }} placeholder="目标值" />
                </Form.Item>
              </Col>
              <Col span={10}>
                <Form.Item name={`${q.toLowerCase()}_actual`} label="完成" style={{ marginBottom: 8 }}>
                  <InputNumber style={{ width: '100%' }} placeholder="完成值" />
                </Form.Item>
              </Col>
            </Row>
          ))}
        </Form>
      </Modal>
      </>)}
    </div>
  );
}

export default KpiPage;
