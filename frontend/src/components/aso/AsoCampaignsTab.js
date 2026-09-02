import React, { useEffect, useRef, useState } from 'react';
import { Table, Button, Space, Tag, Select, Modal, Form, Input, InputNumber, Popconfirm, message, Row, Col, Empty } from 'antd';

import { asoApi, asoBus } from '../../services/asoService';
import useSubmitGuard from '../../hooks/useSubmitGuard';
import { useAuth } from '../../hooks/useAuth';
import { can } from '../../permissions/ability';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';

function AsoCampaignsTab() {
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

  useEffect(() => { fetchData(); }, [selProduct]);
  // 卸载即作废在途请求，防卸载后 setState
  useEffect(() => () => { fetchSeq.current += 1; }, []);

  const fetchData = () => {
    const my = ++fetchSeq.current;
    setLoading(true);
    setLoadError('');
    const params = {};
    if (selProduct) params.product_ids = String(selProduct);
    asoApi.getCampaigns(params).then(res => { if (my !== fetchSeq.current) return; if (res.code === 0) setData(res.data || []); })
      .catch((error) => { if (my !== fetchSeq.current) return; setLoadError(notifyFetchError(error, '加载投放计划失败')); })
      .finally(() => { if (my === fetchSeq.current) setLoading(false); });
  };

  const handleEdit = (record) => { setEditingRecord(record); form.setFieldsValue(record); setModalVisible(true); };
  const handleAdd = () => { setEditingRecord(null); form.resetFields(); setModalVisible(true); };

  // 新建计划是非幂等写：Modal 的确定键在请求返回前不禁用，双击就是两条一模一样的投放计划。
  // useSubmitGuard 内部用 ref 上锁（state 要等下一次渲染，同 tick 双击拦不住），
  // isSubmitting 只负责把按钮切成 loading。
  const { submit: handleSave, isSubmitting } = useSubmitGuard(async () => {
    try {
      const vals = await form.validateFields();
      const res = editingRecord ? await asoApi.updateCampaign(editingRecord.id, vals) : await asoApi.createCampaign(vals);
      if (res.code === 0) { message.success(editingRecord ? '已更新' : '已创建'); setModalVisible(false); fetchData(); }
      else message.error(res.message);
    } catch (e) { if (!e?.errorFields) notifyFetchError(e, '保存失败'); }
  });

  const handleDelete = async (id) => {
    try { await asoApi.deleteCampaign(id); message.success('已删除'); fetchData(); }
    catch (error) { notifyFetchError(error, '删除失败'); }
  };

  // 状态是分类不是好坏，不该占用语义色（全站绿=落后/风险，用 green 标「已完成」正好相反），
  // 蓝色更是全站唯一一处语义蓝。改走令牌 + 中文文案。
  const STATUS_META = {
    draft:     { label: '草稿',   color: 'var(--mute)' },
    active:    { label: '进行中', color: 'var(--accent)' },
    completed: { label: '已完成', color: 'var(--up)' },      // 完成=达成=红
    cancelled: { label: '已取消', color: 'var(--mute)' },
  };

  const columns = [
    { title: '月份', dataIndex: 'campaign_month', width: 90 },
    { title: '名称', dataIndex: 'name', width: 200 },
    { title: '产品', dataIndex: ['product', 'name'], width: 120 },
    { title: '计划量级', dataIndex: 'total_plan_volume', width: 100 },
    { title: '计划费用', dataIndex: 'total_plan_cost', width: 100, render: v => `¥${Number(v || 0).toFixed(0)}` },
    { title: '状态', dataIndex: 'status', width: 80, render: (v) => { const m = STATUS_META[v] || { label: v, color: 'var(--mute)' }; return <Tag color={m.color}>{m.label}</Tag>; } },
    { title: '负责人', dataIndex: 'owner_name', width: 100 },
    { title: '创建时间', dataIndex: 'created_at', width: 110, render: v => v ? String(v).slice(0, 10) : '-' },
    { title: '操作', key: 'actions', width: 160, render: (_, r) => canWrite ? (
      <Space size="small">
        <Button className="icon-action" size="small" aria-label="编辑投放计划" title="编辑" icon={<LedgerIcon name="edit" />} onClick={() => handleEdit(r)} />
        <Popconfirm title="确定删除？" onConfirm={() => handleDelete(r.id)}>
          <Button className="icon-action" size="small" danger aria-label="删除投放计划" title="删除" icon={<LedgerIcon name="trash" />} />
        </Popconfirm>
      </Space>
    ) : null },
  ];

  return (
    <div>
      <Row gutter={8} style={{ marginBottom: 16 }}>
        <Col><Select placeholder="产品(全部)" allowClear value={selProduct} onChange={setSelProduct} style={{ width: 180 }}>{products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}</Select></Col>
        {canWrite && <Col><Button type="primary" icon={<LedgerIcon name="plus" />} onClick={handleAdd}>新增计划</Button></Col>}
      </Row>
      <Table columns={columns} dataSource={data} rowKey="id" loading={loading} size="small"
        locale={{ emptyText: loadError ? <Empty description={`${loadError}。请重试。`} /> : <Empty description="当前没有投放计划。可调整产品筛选或点击「新增计划」。" /> }}
        pagination={{ pageSize: 20 }} />

      <Modal title={editingRecord ? '编辑投放计划' : '新增投放计划'} open={modalVisible} onOk={handleSave} confirmLoading={isSubmitting} onCancel={() => setModalVisible(false)} width={500}>
        <Form form={form} layout="vertical">
          <Form.Item name="product_id" label="产品" rules={[{ required: true }]}><Select>{products.map(p => <Select.Option key={p.id} value={p.id}>{p.name}</Select.Option>)}</Select></Form.Item>
          <Form.Item name="campaign_month" label="月份" rules={[{ required: true }]}><Input placeholder="如 2026-05" /></Form.Item>
          <Form.Item name="name" label="计划名称" rules={[{ required: true }]}><Input /></Form.Item>
          <Row gutter={16}>
            <Col span={12}><Form.Item name="total_plan_volume" label="计划量级"><InputNumber style={{ width: '100%' }} min={0} /></Form.Item></Col>
            <Col span={12}><Form.Item name="total_plan_cost" label="计划费用"><InputNumber style={{ width: '100%' }} min={0} step={0.01} /></Form.Item></Col>
          </Row>
          <Form.Item name="objective" label="目标"><Input.TextArea rows={2} /></Form.Item>
          <Form.Item name="strategy" label="策略"><Input.TextArea rows={3} /></Form.Item>
          <Form.Item name="owner_name" label="负责人"><Input /></Form.Item>
          <Form.Item name="status" label="状态" initialValue="draft"><Select>
            <Select.Option value="draft">草稿</Select.Option>
            <Select.Option value="active">进行中</Select.Option>
            <Select.Option value="completed">已完成</Select.Option>
            <Select.Option value="cancelled">已取消</Select.Option>
          </Select></Form.Item>
        </Form>
      </Modal>
    </div>
  );
}

export default AsoCampaignsTab;
