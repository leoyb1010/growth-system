import SurfaceModal from '../ui/SurfaceModal';
import React, { useEffect, useState } from 'react';
import { fmtInt, fmtRatioPct } from '../../utils/format';
import { Table, Button, Space, Form, Input, InputNumber, Select, Switch, Popconfirm, message, Divider, Tag } from 'antd';

import { cpsApi } from '../../services/cpsService';
import useSubmitGuard from '../../hooks/useSubmitGuard';
import PercentInput from './PercentInput';
import MoneyInput from './MoneyInput';
import LedgerIcon from '../ui/LedgerIcon';
import { notifyFetchError } from '../../utils/constants';

const numericStyle = { fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' };
const renderStatus = status => (
  <Tag style={{ color: status === 'active' ? 'var(--ink)' : 'var(--faint)', background: 'var(--sunk)' }}>
    {status === 'active' ? '启用' : status === 'inactive' ? '停用' : '—'}
  </Tag>
);

const METRIC_LABELS = {
  new_refund_rate: '新签退款率', renewal_refund_rate: '续费退款率',
  after_sale_refund_rate: '售后退款率', new_terminate_rate: '解约率',
  complaint_count: '客诉数', effective_amount: '有效收入',
};
const RATE_METRICS = ['new_refund_rate', 'renewal_refund_rate', 'after_sale_refund_rate', 'new_terminate_rate'];

// 与预警列表同一写法：比率阈值 0–1 小数，缺失「—」
function fmtThreshold(metric, threshold) {
  return RATE_METRICS.includes(metric) ? fmtRatioPct(threshold, 1) : fmtInt(threshold);
}

function CpsAdminTab() {
  const [channels, setChannels] = useState([]);
  const [products, setProducts] = useState([]);
  const [rules, setRules] = useState([]);
  const [chModal, setChModal] = useState(false);
  const [prModal, setPrModal] = useState(false);
  const [ruleModal, setRuleModal] = useState(false);
  const [editCh, setEditCh] = useState(null);
  const [editPr, setEditPr] = useState(null);
  const [editRule, setEditRule] = useState(null);
  const [chForm] = Form.useForm();
  const [prForm] = Form.useForm();
  const [ruleForm] = Form.useForm();
  const [loadError, setLoadError] = useState('');

  useEffect(() => { loadAll(); }, []);

  const loadAll = async () => {
    try {
      const [ch, pr, rl] = await Promise.all([cpsApi.getChannels(), cpsApi.getProducts(), cpsApi.getAlertRules()]);
      if (ch.code === 0) setChannels(ch.data || []);
      if (pr.code === 0) setProducts(pr.data || []);
      if (rl.code === 0) setRules(rl.data || []);
      setLoadError('');
    } catch (e) {
      // 不能吞（原来是 /* ignore */）：加载失败时三张表全空，看上去就像「本来就没有
      // 渠道/产品/规则」，管理员会照着空表重新建一遍，直接造出重复字典。必须说清是加载失败。
      setLoadError(notifyFetchError(e, '加载字典失败'));
    }
  };

  // 创建类操作全部套 useSubmitGuard：Modal 的确定键在请求返回前不会禁用，
  // 同一 tick 双击会创建两条渠道/产品/规则（非幂等），只能在提交侧上锁。
  const { submit: saveChannel, isSubmitting: chSubmitting } = useSubmitGuard(async () => {
    try { const vals = await chForm.validateFields(); const res = editCh ? await cpsApi.updateChannel(editCh.id, vals) : await cpsApi.createChannel(vals);
      if (res.code === 0) { setChModal(false); loadAll(); message.success(editCh ? '已更新' : '渠道已创建'); }
      else message.error(res.message || '保存失败');
    } catch (e) { if (!e?.errorFields) notifyFetchError(e, '保存失败'); }
  });

  const { submit: saveProduct, isSubmitting: prSubmitting } = useSubmitGuard(async () => {
    try { const vals = await prForm.validateFields(); const res = editPr ? await cpsApi.updateProduct(editPr.id, vals) : await cpsApi.createProduct(vals);
      if (res.code === 0) { setPrModal(false); loadAll(); message.success(editPr ? '已更新' : '产品已创建'); }
      else message.error(res.message || '保存失败');
    } catch (e) { if (!e?.errorFields) notifyFetchError(e, '保存失败'); }
  });

  // 删规则同样要接住失败：原来裸 await，403/500 时既没提示也留未处理 rejection
  const deleteRule = async (id) => {
    try { const res = await cpsApi.deleteAlertRule(id); if (res.code === 0) message.success('已删除'); else message.error(res.message || '删除失败'); loadAll(); }
    catch (e) { notifyFetchError(e, '删除失败'); }
  };

  const { submit: saveRule, isSubmitting: ruleSubmitting } = useSubmitGuard(async () => {
    try { const vals = await ruleForm.validateFields(); const code = vals.name ? String(vals.name).trim().toLowerCase().replace(/\s+/g,'_').replace(/[^a-z0-9_]/g,'') : 'rule'; const res = await cpsApi.upsertAlertRule({ ...vals, code: code || 'rule_'+Date.now().toString(36), id: editRule?.id });
      if (res.code === 0) { setRuleModal(false); loadAll(); message.success(editRule ? '已更新' : '规则已创建'); }
      else message.error(res.message || '保存失败');
    } catch (e) { if (!e?.errorFields) notifyFetchError(e, '保存失败'); }
  });

  return (
    <div className="ui-page-cpsadmintab">
      {loadError && (
        <div style={{ marginBottom: 12, padding: '8px 12px', background: 'var(--downWash)', borderLeft: '3px solid var(--down)', color: 'var(--down)', fontSize: 'var(--fs-5)' }}>
          {loadError}
          <Button type="link" size="small" style={{ padding: '0 6px', height: 'auto' }} onClick={loadAll} className="ui-control">重试</Button>
        </div>
      )}
      <h4>渠道管理</h4>
      <Button type="primary" icon={<LedgerIcon name="plus" />} size="small" onClick={() => { setEditCh(null); chForm.resetFields(); setChModal(true); }} style={{ marginBottom: 12 }} className="ui-control">新增渠道</Button>
      <Table dataSource={channels} rowKey="id" size="small" pagination={false} scroll={{ x: 'max-content' }} columns={[
        { title: '名称', dataIndex: 'name', width: 120 },
        { title: '联系人', dataIndex: 'contact_name', width: 100 },
        { title: '联系信息', dataIndex: 'contact_info', width: 160, ellipsis: true },
        { title: '佣金率', dataIndex: 'commission_rate', width: 80, render: v => <span style={numericStyle}>{v == null ? '-' : (Number(v) * 100).toFixed(2) + '%'}</span> },
        { title: '状态', dataIndex: 'status', width: 80, render: renderStatus },
        { title: '创建时间', dataIndex: 'created_at', width: 110, render: v => v ? String(v).slice(0, 10) : '-' },
        { title: '操作', key: 'actions', width: 100, render: (_, r) => (
          <Space size="small">
            <Button size="small" aria-label={`编辑渠道 ${r.name || ''}`} title="编辑" icon={<LedgerIcon name="edit" />} onClick={() => { setEditCh(r); chForm.setFieldsValue(r); setChModal(true); }}  className="ui-control"/>
          </Space>
        ) }
      ]}  className="ui-table"/>

      <Divider />
      <h4>产品管理</h4>
      <Button type="primary" icon={<LedgerIcon name="plus" />} size="small" onClick={() => { setEditPr(null); prForm.resetFields(); setPrModal(true); }} style={{ marginBottom: 12 }} className="ui-control">新增产品</Button>
      <Table dataSource={products} rowKey="id" size="small" pagination={false} scroll={{ x: 'max-content' }} columns={[
        { title: '名称', dataIndex: 'name', width: 120 },
        { title: '类型', dataIndex: 'product_type', width: 80 },
        { title: '单价', dataIndex: 'unit_price', width: 80, render: v => <span style={numericStyle}>{v == null ? '-' : Number(v).toFixed(2)}</span> },
        { title: '状态', dataIndex: 'status', width: 80, render: renderStatus },
        { title: '操作', key: 'actions', width: 100, render: (_, r) => (
          <Button size="small" aria-label={`编辑产品 ${r.name || ''}`} title="编辑" icon={<LedgerIcon name="edit" />} onClick={() => { setEditPr(r); prForm.setFieldsValue(r); setPrModal(true); }}  className="ui-control"/>
        ) }
      ]}  className="ui-table"/>

      <Divider />
      <h4>预警规则</h4>
      <Button type="primary" icon={<LedgerIcon name="plus" />} size="small" onClick={() => { setEditRule(null); ruleForm.resetFields(); ruleForm.setFieldsValue({ level: 'warning', operator: '>=', scope_type: 'global', enabled: true }); setRuleModal(true); }} style={{ marginBottom: 12 }} className="ui-control">新增规则</Button>
      <Table dataSource={rules} rowKey="id" size="small" pagination={false} scroll={{ x: 'max-content' }} columns={[
        { title: '名称', dataIndex: 'name', width: 140 },
        { title: '指标', dataIndex: 'metric', width: 110, render: v => METRIC_LABELS[v] || v },
        { title: '条件', key: 'cond', width: 100, render: (_, r) => `${r.operator} ${fmtThreshold(r.metric, r.threshold_value)}` },
        { title: '级别', dataIndex: 'level', width: 80, render: v => <Tag color={v==='critical'?'var(--down)':'var(--downSoft)'}>{v}</Tag> },
        { title: '启用', dataIndex: 'enabled', width: 60, render: v => (v ? '启用' : '停用') },
        { title: '操作', key: 'actions', width: 120, render: (_, r) => (
          <Space size="small">
            <Button size="small" aria-label="编辑预警规则" title="编辑" icon={<LedgerIcon name="edit" />} onClick={() => { setEditRule(r); ruleForm.setFieldsValue(r); setRuleModal(true); }}  className="ui-control"/>
            <Popconfirm title="确定删除？" onConfirm={() => deleteRule(r.id)}><Button size="small" danger aria-label="删除预警规则" title="删除" icon={<LedgerIcon name="trash" />}  className="ui-control"/></Popconfirm>
          </Space>
        ) }
      ]}  className="ui-table"/>

      {/* Modal for channels */}
      <SurfaceModal forceRender title={editCh ? '编辑渠道' : '新增渠道'} open={chModal} onOk={saveChannel} confirmLoading={chSubmitting} onCancel={() => setChModal(false)}>
        <Form form={chForm} layout="vertical" className="ui-form">
          <Form.Item name="name" label="名称" rules={[{ required: true }]}><Input  className="ui-field"/></Form.Item>
          <Form.Item name="contact_name" label="联系人"><Input  className="ui-field"/></Form.Item>
          <Form.Item name="contact_info" label="联系信息"><Input  className="ui-field"/></Form.Item>
          <Form.Item name="commission_rate" label="佣金率"><PercentInput /></Form.Item>
          <Form.Item name="status" label="状态"><Select className="ui-field"><Select.Option value="active">启用</Select.Option><Select.Option value="inactive">停用</Select.Option></Select></Form.Item>
        </Form>
      </SurfaceModal>

      {/* Modal for products */}
      <SurfaceModal forceRender title={editPr ? '编辑产品' : '新增产品'} open={prModal} onOk={saveProduct} confirmLoading={prSubmitting} onCancel={() => setPrModal(false)}>
        <Form form={prForm} layout="vertical" className="ui-form">
          <Form.Item name="name" label="名称" rules={[{ required: true }]}><Input  className="ui-field"/></Form.Item>
          <Form.Item name="product_type" label="类型"><Input  className="ui-field"/></Form.Item>
          <Form.Item name="unit_price" label="单价"><MoneyInput /></Form.Item>
          <Form.Item name="status" label="状态"><Select className="ui-field"><Select.Option value="active">启用</Select.Option><Select.Option value="inactive">停用</Select.Option></Select></Form.Item>
        </Form>
      </SurfaceModal>

      {/* Modal for rules */}
      <SurfaceModal forceRender title={editRule ? '编辑规则' : '新增规则'} open={ruleModal} onOk={saveRule} confirmLoading={ruleSubmitting} onCancel={() => setRuleModal(false)} width={500}>
        <Form form={ruleForm} layout="vertical" className="ui-form">
          <Form.Item name="name" label="名称" rules={[{ required: true }]}><Input  className="ui-field"/></Form.Item>
          <Form.Item name="metric" label="监控指标" rules={[{ required: true }]}>
            <Select className="ui-field">
              <Select.Option value="new_refund_rate">新签退款率</Select.Option>
              <Select.Option value="renewal_refund_rate">续费退款率</Select.Option>
              <Select.Option value="after_sale_refund_rate">售后退款率</Select.Option>
              <Select.Option value="new_terminate_rate">解约率</Select.Option>
              <Select.Option value="complaint_count">客诉数</Select.Option>
            </Select>
          </Form.Item>
          <Form.Item name="operator" label="操作符"><Select className="ui-field"><Select.Option value=">=">大于等于</Select.Option><Select.Option value=">">大于</Select.Option><Select.Option value="<">小于</Select.Option><Select.Option value="<=">小于等于</Select.Option></Select></Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, cur) => prev.metric !== cur.metric}>
            {({ getFieldValue }) => {
              const metric = getFieldValue('metric');
              const isRate = RATE_METRICS.includes(metric);
              return (
                <Form.Item name="threshold_value" label="阈值" tooltip={isRate ? '百分比，如输入30表示30%' : '直接输入数值'}>
                  {isRate ? <PercentInput /> : <InputNumber step={1} min={0} style={{ width: '100%' }}  className="ui-field"/>}
                </Form.Item>
              );
            }}
          </Form.Item>
          <Form.Item name="level" label="预警级别"><Select className="ui-field"><Select.Option value="warning">警告</Select.Option><Select.Option value="critical">严重</Select.Option></Select></Form.Item>
          <Form.Item name="enabled" label="启用" valuePropName="checked"><Switch /></Form.Item>
        </Form>
      </SurfaceModal>
    </div>
  );
}

export default CpsAdminTab;
