import SurfaceModal from '../ui/SurfaceModal';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Table, Button, Space, Tag, Select, DatePicker, Form, InputNumber, message, Row, Col } from 'antd';
import EmptyState from '../EmptyState';

import { asoApi, asoBus } from '../../services/asoService';
import { useAuth } from '../../hooks/useAuth';
import { can } from '../../permissions/ability';
import dayjs from 'dayjs';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';
import { fmtInt } from '../../utils/format';

function AsoMetadataTab() {
  const { user } = useAuth();
  const role = user?.role || 'dept_staff';
  const asoRole = user?.aso_role;
  const canWrite = can(role, 'aso.write', null, asoRole);

  const [loading, setLoading] = useState(false);
  const [data, setData] = useState([]);
  const [products, setProducts] = useState([]);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  const [form] = Form.useForm();
  const [selProduct, setSelProduct] = useState(undefined);
  // 指定日期查覆盖：不选＝保持原来的"全部日期"行为
  const [selDate, setSelDate] = useState(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    const loadProducts = () => asoApi.getProducts().then(r => { if (r.code === 0) setProducts(r.data || []); })
      .catch((error) => notifyFetchError(error, '加载产品失败'));
    loadProducts();
    const off = asoBus.on((event) => { if (event === 'products:changed') loadProducts(); });
    return off;
  }, []);
  // 2026-08-29 审计 FE-N1：快速切产品时旧响应可能后到，只认最后一次请求
  const fetchSeq = useRef(0);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  useEffect(() => { fetchData(); }, [selProduct, selDate]);
  // 卸载即作废在途请求，防卸载后 setState
  useEffect(() => () => { fetchSeq.current += 1; }, []);

  const fetchData = () => {
    const my = ++fetchSeq.current;
    setLoading(true);
    setLoadError('');
    const params = {};
    if (selProduct) params.product_ids = String(selProduct);
    // 日期参数名与后端约定为 stat_date；后端若尚未支持会原样忽略，前端不因此报错
    if (selDate) params.stat_date = selDate.format('YYYY-MM-DD');
    asoApi.getBaselineMetrics(params).then(res => { if (my !== fetchSeq.current) return; if (res.code === 0) setData(res.data || []); })
      .catch((error) => { if (my !== fetchSeq.current) return; setLoadError(notifyFetchError(error, '加载关键词覆盖失败')); })
      .finally(() => { if (my === fetchSeq.current) setLoading(false); });
  };

  // 优雅降级：后端若还没接 stat_date，会把全部日期都返回来。
  // 这里按所选日期再筛一遍，保证"选了日期"这件事在界面上一定生效。
  const viewData = useMemo(() => {
    if (!selDate) return data;
    const target = selDate.format('YYYY-MM-DD');
    return (data || []).filter(r => String(r?.stat_date || '').slice(0, 10) === target);
  }, [data, selDate]);

  const handleEdit = (record) => {
    setEditingRecord(record);
    form.setFieldsValue({ ...record, stat_date: record.stat_date ? dayjs(record.stat_date) : null });
    setModalVisible(true);
  };
  // 新增时沿用筛选区已选的产品与日期，省掉一次重复选择
  const handleAdd = () => { setEditingRecord(null); form.resetFields(); form.setFieldsValue({ stat_date: selDate || dayjs(), product_id: selProduct }); setModalVisible(true); };

  const handleSave = async () => {
    try {
      const vals = await form.validateFields();
      const payload = { ...vals, stat_date: vals.stat_date.format('YYYY-MM-DD') };
      const res = await asoApi.upsertBaselineMetric(payload);
      if (res.code === 0) { message.success('数据已更新'); setModalVisible(false); fetchData(); }
      else message.error(res.message);
    } catch (e) { if (!e?.errorFields) notifyFetchError(e, '保存失败'); }
  };

  const handleImport = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.xlsx,.csv';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const fd = new FormData();
      fd.append('file', file);
      if (selProduct) fd.append('default_product_id', selProduct);
      try {
        const res = await asoApi.importBaselineMetrics(fd);
        if (res.code === 0) {
          message.success(`成功导入 ${fmtInt(res.data.success)} 条基准数据`);
          fetchData();
        } else {
          message.error(res.message || '导入失败');
        }
      } catch (error) { notifyFetchError(error, '导入出错'); }
    };
    input.click();
  };

  const columns = [
    { title: '产品', dataIndex: ['product', 'name'], width: 120, fixed: 'left' },
    { title: '日期', dataIndex: 'stat_date', width: 110 },
    { title: '总覆盖', dataIndex: 'keyword_coverage', width: 90 },
    { title: '有效覆盖', dataIndex: 'effective_keyword_coverage', width: 90 },
    { title: '有效 T3', dataIndex: 'effective_t3_keywords', width: 90, render: v => <Tag>{v}</Tag> },
    { title: '有效 T10', dataIndex: 'effective_t10_keywords', width: 90, render: v => <Tag color="var(--mute)">{v}</Tag> },
    { title: '总榜排名', dataIndex: 'overall_rank', width: 90 },
    { title: '分类榜排名', dataIndex: 'category_rank', width: 100 },
    { title: '来源', dataIndex: 'source', width: 100, render: v => <Tag>{v === 'excel_import' ? 'Excel导入' : '手动录入'}</Tag> },
    ...(canWrite ? [{ title: '操作', key: 'actions', width: 80, fixed: 'right', render: (_, r) => (
      <Button className={["icon-action", 'ui-control'].filter(Boolean).join(' ')} size="small" aria-label="编辑关键词覆盖" title="编辑" icon={<LedgerIcon name="edit" />} onClick={() => handleEdit(r)} />
    ) }] : []),
  ];

  return (
    <div className="ui-page-asometadatatab">
      <Row gutter={8} style={{ marginBottom: 16 }}>
        <Col><Select placeholder="产品(全部)" allowClear value={selProduct} onChange={setSelProduct} style={{ width: 180 }} className="ui-field">{products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}</Select></Col>
        <Col><DatePicker placeholder="日期(全部)" allowClear value={selDate} onChange={setSelDate} style={{ width: 160 }}  className="ui-field"/></Col>
        {canWrite && (
          <Col><Space>
            <Button type="primary" icon={<LedgerIcon name="plus" />} onClick={handleAdd} className="ui-control">更新信息</Button>
            <Button icon={<LedgerIcon name="upload" />} onClick={handleImport} className="ui-control">批量导入</Button>
          </Space></Col>
        )}
      </Row>
      <Table columns={columns} dataSource={viewData} rowKey="id" loading={loading} size="small" pagination={{ pageSize: 20 }} scroll={{ x: 1000 }}
        locale={{ emptyText: loading ? ' ' : loadError
          ? <EmptyState compact variant="error" title="关键词覆盖没能加载出来" reason={`${loadError}。请重试。`} />
          : selDate
            ? <EmptyState compact variant="data" title={`${selDate.format('YYYY-MM-DD')} 没有关键词覆盖数据`} reason="清空日期看全部，或点「更新信息」补录。" />
            : <EmptyState compact variant="data" title="当前没有关键词覆盖数据" reason="选择产品后点「更新信息」，或批量导入。" /> }}  className="ui-table"/>

      <SurfaceModal title={editingRecord ? '编辑基准指标' : '新增基准指标'} open={modalVisible} onOk={handleSave} onCancel={() => setModalVisible(false)} width={650}>
        <Form form={form} layout="vertical" className="ui-form">
          <Row gutter={16}>
            <Col span={12}><Form.Item name="product_id" label="产品" rules={[{ required: true }]}><Select className="ui-field">{products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}</Select></Form.Item></Col>
            <Col span={12}><Form.Item name="stat_date" label="日期" rules={[{ required: true }]}><DatePicker style={{ width: '100%' }}  className="ui-field"/></Form.Item></Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}><Form.Item name="keyword_coverage" label="关键词覆盖数"><InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/></Form.Item></Col>
            <Col span={12}><Form.Item name="effective_keyword_coverage" label="有效关键词覆盖数"><InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/></Form.Item></Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}><Form.Item name="effective_t3_keywords" label="有效 T3 关键词数"><InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/></Form.Item></Col>
            <Col span={12}><Form.Item name="effective_t10_keywords" label="有效 T10 关键词数"><InputNumber style={{ width: '100%' }} min={0}  className="ui-field"/></Form.Item></Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}><Form.Item name="overall_rank" label="总榜排名"><InputNumber style={{ width: '100%' }} min={1}  className="ui-field"/></Form.Item></Col>
            <Col span={12}><Form.Item name="category_rank" label="分类榜排名"><InputNumber style={{ width: '100%' }} min={1}  className="ui-field"/></Form.Item></Col>
          </Row>
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default AsoMetadataTab;
