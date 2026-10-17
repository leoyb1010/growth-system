import SurfaceModal from './ui/SurfaceModal';
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Tag, Table, Form, Input, InputNumber, Select, Switch, Space, message, Tooltip, Popconfirm } from 'antd';

import { api } from '../hooks/useAuth';
import LedgerIcon from './ui/LedgerIcon';
import { notifyFetchError } from '../utils/constants';
import useSubmitGuard from '../hooks/useSubmitGuard';

const LEVEL_TAG = { warning: { color: 'var(--downSoft)', label: '预警' }, critical: { color: 'var(--down)', label: '告急' }, info: { color: 'var(--graphite)', label: '提示' } };
const METRIC_OPTIONS = [
  { value: 'prob_year', label: '全年达成概率(%)' },
  { value: 'p50_year_drop_pct', label: '全年预测7日下修(%)' },
  { value: 'gap_widen_pct', label: '缺口7日扩大(占全年目标%)' },
  { value: 'cps_renewal_drop_pct', label: 'CPS续费日均7日下滑(%)' },
  { value: 'data_stale_days', label: 'CPS数据断更天数' },
  { value: 'data_revision', label: '历史数据被修订' },
];
const SCOPE_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'company', label: '仅公司级' },
  { value: 'dept', label: '仅部门级' },
  { value: 'cps', label: '仅CPS' },
];

/** 告警规则管理弹窗（admin）：表格 + 编辑 + 立即检测 */
function RulesModal({ open, onClose, onChecked }) {
  const [rules, setRules] = useState([]);
  const [loading, setLoading] = useState(false);
  const [editRule, setEditRule] = useState(null); // null=关闭, {}=新建, {...}=编辑
  const [checking, setChecking] = useState(false);
  const [form] = Form.useForm();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/forecast/alert-rules');
      if (res.code === 0) setRules(res.data || []);
    } catch (err) { notifyFetchError(err, '获取规则失败'); }
    setLoading(false);
  }, []);

  useEffect(() => { if (open) load(); }, [open, load]);

  const openEditor = (rule) => {
    setEditRule(rule || {});
    form.setFieldsValue(rule ? { ...rule, threshold_value: Number(rule.threshold_value) } : {
      code: '', name: '', level: 'warning', metric: 'prob_year', operator: '<=', threshold_value: 60,
      scope_type: 'all', cooldown_days: 7, enabled: true, remark: '',
    });
  };

  const handleSave = async (values) => {
    try {
      const res = await api.post('/forecast/alert-rules', { ...values, id: editRule?.id });
      if (res.code === 0) { message.success('已保存'); setEditRule(null); load(); }
      else message.error(res.message || '保存失败');
    } catch (err) { notifyFetchError(err, '保存失败'); }
  };

  const { submit: guardedSave, isSubmitting: savingRule } = useSubmitGuard(handleSave);

  const handleDelete = async (id) => {
    try {
      const res = await api.delete(`/forecast/alert-rules/${id}`);
      if (res.code === 0) { message.success('已删除'); load(); }
      else message.error(res.message || '删除失败');
    } catch (err) { notifyFetchError(err, '删除失败'); }
  };

  const handleCheckNow = async () => {
    setChecking(true);
    try {
      const res = await api.post('/forecast/alerts/check-now');
      if (res.code === 0) {
        message.success(`检测完成：快照 ${res.data.snapshots_saved} 行，新告警 ${res.data.new_alerts} 条`);
        onChecked && onChecked();
      } else message.error(res.message || '检测失败');
    } catch (err) { notifyFetchError(err, '检测失败'); }
    setChecking(false);
  };

  const columns = [
    { title: '规则', dataIndex: 'name', render: (v, r) => <span>{v}<div style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)' }}>{r.code}</div></span> },
    { title: '条件', render: (r) => <span style={{ fontSize: 'var(--fs-5)' }}>{(METRIC_OPTIONS.find((m) => m.value === r.metric)?.label) || r.metric} {r.operator} {Number(r.threshold_value)}</span> },
    { title: '级别', dataIndex: 'level', width: 70, render: (v) => <Tag color={LEVEL_TAG[v]?.color}>{LEVEL_TAG[v]?.label || v}</Tag> },
    { title: '范围', dataIndex: 'scope_type', width: 80, render: (v) => SCOPE_OPTIONS.find((s) => s.value === v)?.label || v },
    { title: '冷却', dataIndex: 'cooldown_days', width: 60, render: (v) => `${v} 天` },
    { title: '启用', dataIndex: 'enabled', width: 60, render: (v) => (v ? <Tag color="var(--up)">开</Tag> : <Tag>关</Tag>) },
    {
      title: '操作', width: 110, render: (r) => (
        <Space size={4}>
          <Button size="small" type="link" onClick={() => openEditor(r)} className="ui-control">编辑</Button>
          <Popconfirm title="确认删除该规则？" onConfirm={() => handleDelete(r.id)}>
            <Button size="small" type="link" danger className="ui-control">删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <SurfaceModal title={<span><LedgerIcon name="settings" style={{ marginRight: 8 }} />预测告警规则</span>}
      open={open} onCancel={onClose} footer={null} width={760}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
        <Button size="small" onClick={() => openEditor(null)} className="ui-control">新建规则</Button>
        <Tooltip title="立即生成今日快照并评估全部规则（冷却期内不会重复告警）">
          <Button size="small" type="primary" ghost icon={<LedgerIcon name="play" />} loading={checking} onClick={handleCheckNow} className="ui-control">立即检测</Button>
        </Tooltip>
      </div>
      <Table rowKey="id" size="small" loading={loading} columns={columns} dataSource={rules} pagination={false} scroll={{ x: 'max-content' }} className="ui-table"/>

      <SurfaceModal title={editRule?.id ? '编辑规则' : '新建规则'} open={editRule != null} onCancel={() => setEditRule(null)}
        onOk={() => form.submit()} confirmLoading={savingRule} okText="保存" destroyOnHidden>
        <Form form={form} layout="vertical" onFinish={guardedSave} style={{ marginTop: 8 }} className="ui-form">
          <Space.Compact block>
            <Form.Item name="code" label="代码" rules={[{ required: true, message: '必填' }]} style={{ flex: 1, marginRight: 8 }}>
              <Input placeholder="FC_XXX" disabled={!!editRule?.id}  className="ui-field"/>
            </Form.Item>
            <Form.Item name="name" label="名称" rules={[{ required: true, message: '必填' }]} style={{ flex: 1 }}>
              <Input  className="ui-field"/>
            </Form.Item>
          </Space.Compact>
          <Form.Item name="metric" label="指标" rules={[{ required: true }]}>
            <Select options={METRIC_OPTIONS}  className="ui-field"/>
          </Form.Item>
          <Space.Compact block>
            <Form.Item name="operator" label="比较" style={{ width: 90, marginRight: 8 }}>
              <Select options={['<=', '<', '>=', '>', '=='].map((v) => ({ value: v, label: v }))}  className="ui-field"/>
            </Form.Item>
            <Form.Item name="threshold_value" label="阈值" rules={[{ required: true, message: '必填' }]} style={{ flex: 1, marginRight: 8 }}>
              <InputNumber style={{ width: '100%' }}  className="ui-field"/>
            </Form.Item>
            <Form.Item name="cooldown_days" label="冷却(天)" style={{ width: 100 }}>
              <InputNumber min={1} max={90} style={{ width: '100%' }}  className="ui-field"/>
            </Form.Item>
          </Space.Compact>
          <Space.Compact block>
            <Form.Item name="level" label="级别" style={{ flex: 1, marginRight: 8 }}>
              <Select options={[{ value: 'warning', label: '预警' }, { value: 'critical', label: '告急' }]}  className="ui-field"/>
            </Form.Item>
            <Form.Item name="scope_type" label="作用范围" style={{ flex: 1, marginRight: 8 }}>
              <Select options={SCOPE_OPTIONS}  className="ui-field"/>
            </Form.Item>
            <Form.Item name="enabled" label="启用" valuePropName="checked" style={{ width: 70 }}>
              <Switch />
            </Form.Item>
          </Space.Compact>
          <Form.Item name="remark" label="备注" style={{ marginBottom: 0 }}>
            <Input.TextArea rows={2}  className="ui-field"/>
          </Form.Item>
        </Form>
      </SurfaceModal>
    </SurfaceModal>
  );
}

/**
 * 预测页顶部告警横幅：开放告警列表（可确认）+ admin 规则入口。
 * 无告警时渲染 null，不占空间。
 */
const COLLAPSE_KEY = 'leobms_fc_alerts_collapsed';

function ForecastAlertBanner({ isAdmin }) {
  const [alerts, setAlerts] = useState([]);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // 折叠态本机记住（2026-09-06 用户反馈：横幅占了主要位置、收不起来、也消不掉）
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch (e) { return false; } });
  const [acking, setAcking] = useState(false);
  const toggleCollapsed = () => setCollapsed((v) => { const n = !v; try { localStorage.setItem(COLLAPSE_KEY, n ? '1' : '0'); } catch (e) { /* 隐私模式 */ } return n; });

  const load = useCallback(async () => {
    try {
      const res = await api.get('/forecast/alerts', { params: { status: 'open', limit: 20 } });
      if (res.code === 0) setAlerts(res.data || []);
    } catch { /* 静默 */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleAck = async (id) => {
    try {
      const res = await api.post(`/forecast/alerts/${id}/ack`);
      if (res.code === 0) { setAlerts((prev) => prev.filter((a) => a.id !== id)); }
      else message.error(res.message || '确认失败');
    } catch (err) { notifyFetchError(err, '确认失败'); }
  };
  // 全部已知悉：逐条确认（后端只有单条 ack），失败的留在横幅上并如实计数
  const handleAckAll = async () => {
    if (acking) return;
    setAcking(true);
    let failed = 0;
    for (const a of alerts) {
      try {
        const res = await api.post(`/forecast/alerts/${a.id}/ack`);
        if (res.code === 0) setAlerts((prev) => prev.filter((x) => x.id !== a.id)); else failed += 1;
      } catch (e) { failed += 1; }
    }
    setAcking(false);
    if (failed) message.warning(`${failed} 条没能确认，仍留在横幅上`); else message.success('全部已知悉');
  };

  const adminExtra = isAdmin && (
    <Button size="small" type="text" icon={<LedgerIcon name="settings" />} onClick={() => setRulesOpen(true)} className="ui-control">规则</Button>
  );

  if (!alerts.length) {
    // 无告警也给 admin 一个规则入口（低调放右上）
    return isAdmin ? (
      <>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 4 }}>{adminExtra}</div>
        <RulesModal open={rulesOpen} onClose={() => setRulesOpen(false)} onChecked={load} />
      </>
    ) : null;
  }

  const hasCritical = alerts.some((a) => a.level === 'critical');
  const shown = expanded ? alerts : alerts.slice(0, 3);
  const headActions = (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <Button size="small" type="text" onClick={handleAckAll} loading={acking} className="ui-control">全部已知悉</Button>
      <Button size="small" type="text" onClick={toggleCollapsed} aria-expanded={!collapsed} className="ui-control">{collapsed ? '展开' : '收起'}</Button>
      {adminExtra}
    </span>
  );

  return (
    <>
      <Alert
        type={hasCritical ? 'error' : 'warning'}
        showIcon
        icon={<LedgerIcon name="alert" />}
        style={{ marginBottom: 12 }}
        message={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontWeight: 700 }}>预测告警 {alerts.length} 条{hasCritical ? '（含告急）' : ''}{collapsed ? ` · ${alerts[0]?.title || ''}${alerts.length > 1 ? ' 等' : ''}` : ''}</span>
            {headActions}
          </div>
        }
        description={collapsed ? null : (
          <div>
            {shown.map((a) => (
              <div key={a.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0', borderTop: '1px dashed var(--line)' }}>
                <Tag color={LEVEL_TAG[a.level]?.color} style={{ margin: 0, flexShrink: 0 }}>{LEVEL_TAG[a.level]?.label || a.level}</Tag>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 'var(--fs-4)', fontWeight: 600 }}>{a.title}</div>
                  <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginTop: 2 }}>{a.message}</div>
                  {a.suggestion && <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginTop: 2 }}>建议：{a.suggestion}</div>}
                </div>
                <Tooltip title="已知悉：从横幅移除，不再提醒">
                  <Button size="small" type="text" icon={<LedgerIcon name="check" />} onClick={() => handleAck(a.id)} className="ui-control">已知悉</Button>
                </Tooltip>
              </div>
            ))}
            {alerts.length > 3 && (
              <Button size="small" type="link" onClick={() => setExpanded(!expanded)} style={{ paddingLeft: 0 }} className="ui-control">
                {expanded ? '收起' : `展开全部 ${alerts.length} 条`}
              </Button>
            )}
          </div>
        )}
      />
      <RulesModal open={rulesOpen} onClose={() => setRulesOpen(false)} onChecked={load} />
    </>
  );
}

export default ForecastAlertBanner;
