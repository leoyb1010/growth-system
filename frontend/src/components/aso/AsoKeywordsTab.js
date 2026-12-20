import SurfaceModal from '../ui/SurfaceModal';
import React, { useEffect, useState } from 'react';
import { Table, Button, Space, Tag, DatePicker, Select, Form, Input, InputNumber, Popconfirm, message, Row, Col } from 'antd';
import EmptyState from '../EmptyState';

import { asoApi, asoBus } from '../../services/asoService';
import { useAuth } from '../../hooks/useAuth';
import { canUser } from '../../permissions/ability';
import useSubmitGuard from '../../hooks/useSubmitGuard';
import dayjs from 'dayjs';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';
import { fmtYuan } from '../../utils/format';
import { loadAsoKeywordOptions } from './loadAsoKeywordOptions';

const numericStyle = { fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' };
const numericCell = (value) => <span style={numericStyle}>{value ?? '—'}</span>;

function AsoKeywordsTab() {
  const { user } = useAuth();
  const canWrite = canUser(user, 'aso.write');

  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0 });
  const [products, setProducts] = useState([]);
  const [keywords, setKeywords] = useState([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  // 多选只在当前页内有效：每次取数都清空，避免翻页后拿着一批看不见的 id 去删
  const [selectedKeys, setSelectedKeys] = useState([]);
  const [form] = Form.useForm();
  const selectedProductId = Form.useWatch('product_id', form);
  const [filters, setFilters] = useState({});
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    const loadProducts = () => asoApi.getProducts()
      .then(r => { if (r.code === 0) setProducts(r.data || []); })
      .catch((error) => notifyFetchError(error, '加载产品失败'));
    loadProducts();
    const off = asoBus.on((event) => { if (event === 'products:changed') loadProducts(); });
    return off;
  }, []);
  useEffect(() => {
    let cancelled = false;
    loadAsoKeywordOptions(params => asoApi.getKeywords(params), () => cancelled)
      .then(rows => { if (!cancelled) setKeywords(rows); })
      .catch(error => { if (!cancelled) notifyFetchError(error, '加载关键词失败'); });
    return () => { cancelled = true; };
  }, []);

  const keywordOptions = keywords.filter(k => Number(k.product_id) === Number(selectedProductId)).map(k => ({ label: k.keyword, value: k.id }));
  // Keep the joined record label visible immediately, including while dictionary pages load.
  if (editingRecord?.keyword?.keyword && editingRecord.keyword_id != null) {
    const current = { label: editingRecord.keyword.keyword, value: editingRecord.keyword_id };
    const index = keywordOptions.findIndex(option => Number(option.value) === Number(current.value));
    if (index >= 0) keywordOptions[index] = current;
    else keywordOptions.unshift(current);
  }

  const updateFilters = (patch) => { setFilters(f => ({ ...f, ...patch })); setPagination(p => ({ ...p, page: 1 })); };

  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((n) => n + 1);
  useEffect(() => asoBus.on((event) => {
    if (event === 'daily-metrics:changed') setRevision((n) => n + 1);
  }), []);

  const queryKey = JSON.stringify([filters, pagination.page, pagination.pageSize]);
  const data = loaded?.queryKey === queryKey ? loaded.rows : [];
  const canChangeRows = canWrite && loaded?.queryKey === queryKey && !loading && !loadError;

  useEffect(() => {
    let active = true;
    setLoading(true);
    setSelectedKeys([]);
    asoApi.getDailyMetrics({ ...filters, page: pagination.page, pageSize: pagination.pageSize })
      .then((res) => {
        if (!active) return;
        if (res.code !== 0 || !Array.isArray(res.data?.rows)) throw new Error(res.message || '日报数据不可用');
        setLoaded({ queryKey, rows: res.data.rows });
        setPagination(p => ({ ...p, total: res.data.total ?? res.data.rows.length }));
        setLoadError('');
      })
      .catch((error) => {
        if (active) setLoadError(notifyFetchError(error, '加载关键词日报失败') || '加载关键词日报失败');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [filters, pagination.page, pagination.pageSize, queryKey, revision]);

  const rankDelta = (v) => {
    if (v === null || v === undefined) return '-';
    if (v > 0) return <Tag color="var(--up)">+{v}</Tag>;
    if (v < 0) return <Tag color="var(--down)">{v}</Tag>;
    return <Tag>0</Tag>;
  };

  const columns = [
    { title: '日期', dataIndex: 'stat_date', width: 100, fixed: 'left' },
    { title: '产品', dataIndex: ['product', 'name'], width: 100 },
    { title: '关键词', dataIndex: ['keyword', 'keyword'], width: 120 },
    { title: '搜索指数', dataIndex: 'search_index', width: 80, render: numericCell },
    { title: '流行度', dataIndex: 'popularity', width: 70, render: numericCell },
    { title: '初始排名', dataIndex: 'initial_rank', width: 80, render: numericCell },
    { title: '所选日期排名', dataIndex: 'current_rank', width: 100, render: (v) => <span style={{ ...numericStyle, fontWeight: 600 }}>{v ?? '-'}</span> },
    { title: '排名变化', dataIndex: 'rank_delta', width: 90, render: v => <span style={numericStyle}>{rankDelta(v)}</span> },
    { title: '量级', dataIndex: 'today_volume', width: 80, render: numericCell },
    { title: '消耗金额', dataIndex: 'cost_amount', width: 90, render: v => fmtYuan(v) },
    // 「历史」入口已下线（2026-09-02）：快照弹窗只列版本号/修改人/时间，看不出改了什么，
    // 这一页的定位是日报明细记录，留 编辑 / 删除 / 批量删除 就够。
    ...(canChangeRows ? [{ title: '操作', key: 'actions', width: 120, fixed: 'right', render: (_, r) => (
      <Space size="small">
        <Button className={["icon-action", 'ui-control'].filter(Boolean).join(' ')} size="small" aria-label="编辑关键词日报" title="编辑" icon={<LedgerIcon name="edit" />} onClick={() => handleEdit(r)} />
        <Popconfirm title="确定删除？" onConfirm={() => handleDelete(r.id)}>
          <Button className={["icon-action", 'ui-control'].filter(Boolean).join(' ')} size="small" danger aria-label="删除关键词日报" title="删除" icon={<LedgerIcon name="trash" />} />
        </Popconfirm>
      </Space>
    ) }] : []),
  ];

  // 选中行只可能来自当前页（换页/刷新会清空），所以描述文案能直接从 data 里取到日期
  const selectedRows = data.filter((r) => selectedKeys.includes(r.id));
  const selectedDates = [...new Set(selectedRows.map((r) => r.stat_date).filter(Boolean))].sort();
  const selectedDateText = selectedDates.length === 0 ? ''
    : selectedDates.length === 1 ? selectedDates[0]
      : `${selectedDates[0]} ~ ${selectedDates[selectedDates.length - 1]}（${selectedDates.length} 天）`;

  const rowSelection = canChangeRows ? {
    selectedRowKeys: selectedKeys,
    onChange: (keys) => setSelectedKeys(keys),
  } : undefined;

  const handleEdit = (record) => {
    if (!canChangeRows) return;
    setEditingRecord(record);
    form.setFieldsValue({ ...record, stat_date: record.stat_date ? dayjs(record.stat_date) : null });
    setModalVisible(true);
  };

  const handleAdd = () => { setEditingRecord(null); form.resetFields(); form.setFieldsValue({ stat_date: dayjs() }); setModalVisible(true); };

  const handleSave = async () => {
    try {
      if (editingRecord && !canChangeRows) return message.error('请先重新加载当前筛选结果');
      const vals = await form.validateFields();
      const payload = { ...vals, stat_date: vals.stat_date.format('YYYY-MM-DD'), ...(editingRecord ? { version: editingRecord.version } : { create_only: true }) };
      const res = editingRecord ? await asoApi.updateDailyMetric(editingRecord.id, payload) : await asoApi.upsertDailyMetric(payload);
      if (res.code === 0) { message.success(editingRecord ? '已更新' : '已创建'); setModalVisible(false); }
      else message.error(res.message);
    } catch (e) { if (!e?.errorFields) notifyFetchError(e, '保存失败'); }
  };

  const handleDelete = async (id) => {
    if (!canChangeRows) return;
    try {
      const res = await asoApi.deleteDailyMetric(id);
      if (res.code === 0) message.success('已删除');
      else message.error(res.message || '删除失败');
    }
    catch (error) { notifyFetchError(error, '删除失败'); }
  };

  // 批量删除走提交锁：服务端不去重，双击就是两次删除请求
  const { submit: submitBatchDelete, isSubmitting: batchDeleting } = useSubmitGuard(async () => {
    const ids = selectedKeys;
    if (!canChangeRows || !ids.length) return;
    try {
      const res = await asoApi.batchDeleteDailyMetrics(ids);
      if (res.code === 0) {
        message.success(`已删除 ${res.data?.deleted ?? ids.length} 条`);
        setSelectedKeys([]);
      } else {
        message.error(res.message || '批量删除失败');
      }
    } catch (error) { notifyFetchError(error, '批量删除失败'); }
  });

  const handleExport = async () => {
    try { const res = await asoApi.exportDailyMetrics(filters); const url = window.URL.createObjectURL(new Blob([res])); const a = document.createElement('a'); a.href = url; a.download = `aso_metrics_${dayjs().format('YYYYMMDD')}.csv`; a.click(); }
    catch (error) { notifyFetchError(error, '导出失败'); }
  };

  return (
    <div className="ui-page-asokeywordstab">
      <Row gutter={[8, 8]} style={{ marginBottom: 16 }}>
        <Col><DatePicker.RangePicker onChange={(dates) => {
          if (!dates) return updateFilters({ start_date: undefined, end_date: undefined });
          updateFilters({ start_date: dates[0].format('YYYY-MM-DD'), end_date: dates[1].format('YYYY-MM-DD') });
        }}  className="ui-field"/></Col>
        <Col><Select placeholder="产品" allowClear onChange={v => updateFilters({ product_ids: v })} style={{ width: 150 }} className="ui-field">{products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}</Select></Col>
        {canWrite && (
          <Col><Space>
            <Button type="primary" icon={<LedgerIcon name="plus" />} onClick={handleAdd} className="ui-control">新增</Button>
            <Button icon={<LedgerIcon name="download" />} onClick={handleExport} className="ui-control">导出CSV</Button>
            {canChangeRows && selectedKeys.length > 0 && (
              <Popconfirm
                title={`删除选中 ${selectedKeys.length} 条？`}
                description={selectedDateText ? `${selectedDateText} 的日报明细，删除后不可恢复` : '删除后不可恢复'}
                okText="删除"
                okButtonProps={{ danger: true, loading: batchDeleting }}
                onConfirm={submitBatchDelete}
              >
                <Button danger icon={<LedgerIcon name="trash" />} loading={batchDeleting} className="ui-control">删除选中 {selectedKeys.length} 条</Button>
              </Popconfirm>
            )}
          </Space></Col>
        )}
      </Row>
      {loadError && <div role="alert" style={{ marginBottom: 12, color: 'var(--dim)' }}>
        {loadError}。{data.length > 0 && '当前保留上次数据，仅供查看。'}
        <Button onClick={refresh} loading={loading} size="small" className="ui-control">重试</Button>
      </div>}
      <Table columns={columns} dataSource={data} rowKey="id" loading={loading} scroll={{ x: 1500 }} rowSelection={rowSelection}
        locale={{ emptyText: loading || loadError ? ' ' : <EmptyState compact variant="data" title="当前筛选范围内没有关键词日报" reason="调整日期，或点「新增」录入。" /> }}
        pagination={{ current: pagination.page, pageSize: pagination.pageSize, total: loaded?.queryKey === queryKey ? pagination.total : 0, onChange: (p, size) => setPagination(prev => ({ ...prev, page: size === prev.pageSize ? p : 1, pageSize: size })) }} size="small"  className="ui-table"/>

      <SurfaceModal className="aso-keyword-modal" title={editingRecord ? '编辑日报数据' : '新增日报数据'} open={modalVisible} onOk={handleSave} onCancel={() => setModalVisible(false)} width={700}>
        <Form form={form} layout="vertical" className="ui-form">
          <Row gutter={16}>
            <Col span={12}><Form.Item name="stat_date" label="日期" rules={[{ required: true }]}><DatePicker disabled={!!editingRecord} style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
            <Col span={12}><Form.Item name="product_id" label="产品" rules={[{ required: true }]}><Select disabled={!!editingRecord} onChange={() => form.setFieldValue('keyword_id', undefined)} className="ui-field">{products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}</Select></Form.Item></Col>
          </Row>
          <Form.Item name="keyword_id" label="关键词" rules={[{ required: true }]}><Select disabled={!!editingRecord || !selectedProductId} showSearch placeholder={selectedProductId ? '选择关键词' : '请先选择产品'} filterOption={(input, option) => (option?.label ?? '').toLowerCase().includes(input.toLowerCase())} options={keywordOptions}  className="ui-field"/></Form.Item>
          <details className="aso-optional-fields">
            <summary>可选指标与备注（展开填写）</summary>
            <Form.Item name="keyword_status" label="关键词状态"><Input placeholder="如：权重较弱、到榜维护"  className="ui-field"/></Form.Item>
            <Row gutter={16}>
              <Col xs={12} sm={6}><Form.Item name="search_index" label="搜索指数"><InputNumber style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
              <Col xs={12} sm={6}><Form.Item name="popularity" label="流行度"><InputNumber style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
              <Col xs={12} sm={6}><Form.Item name="yesterday_volume" label="昨日量级"><InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/></Form.Item></Col>
              <Col xs={12} sm={6}><Form.Item name="today_volume" label="今日量级"><InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/></Form.Item></Col>
            </Row>
            <Row gutter={16}>
              <Col xs={12} sm={6}><Form.Item name="initial_rank" label="初始排名"><InputNumber style={{ width: '100%' }} min={1}  className="ui-field"/></Form.Item></Col>
              <Col xs={12} sm={6}><Form.Item name="yesterday_rank" label="昨日排名"><InputNumber style={{ width: '100%' }} min={1}  className="ui-field"/></Form.Item></Col>
              <Col xs={12} sm={6}><Form.Item name="current_rank" label="当前排名"><InputNumber style={{ width: '100%' }} min={1}  className="ui-field"/></Form.Item></Col>
              <Col xs={12} sm={6}><Form.Item name="best_rank" label="最高排名"><InputNumber style={{ width: '100%' }} min={1}  className="ui-field"/></Form.Item></Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}><Form.Item name="cost_amount" label="消耗金额"><InputNumber style={{ width: '100%' }} min={0} step={0.01}  className="ui-field"/></Form.Item></Col>
              <Col span={12}><Form.Item name="remark" label="备注"><Input  className="ui-field"/></Form.Item></Col>
            </Row>
          </details>
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default AsoKeywordsTab;
