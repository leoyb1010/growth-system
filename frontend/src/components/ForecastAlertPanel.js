import SurfaceModal from './ui/SurfaceModal';
import React, { useCallback, useEffect, useState } from 'react';
import { Button, Tag, Table, Form, Input, InputNumber, Select, Switch, Space, message, Tooltip, Popconfirm } from 'antd';

import { api } from '../hooks/useAuth';
import BriefBar from './ui/BriefBar';
import './forecastBrief.css';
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
function RulesModal({ open, onClose, onCheck, checking, acking }) {
  const [rules, setRules] = useState([]);
  const [loading, setLoading] = useState(false);
  const [editRule, setEditRule] = useState(null); // null=关闭, {}=新建, {...}=编辑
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
      open={open} centered onCancel={onClose} footer={null} width={760}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
        <Button size="small" onClick={() => openEditor(null)} className="ui-control">新建规则</Button>
        <Tooltip title="立即生成今日快照并评估全部规则（冷却期内不会重复告警）">
          <Button size="small" type="primary" ghost icon={<LedgerIcon name="play" />} loading={checking} onClick={onCheck} disabled={acking} className="ui-control">立即检测</Button>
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

// 和告警接口单次上限一致。达到上限时只确认本批，重新拉取剩余告警。
const ALERT_LIMIT = 200;

function ForecastAlertBanner({ isAdmin }) {
  const [alerts, setAlerts] = useState([]);
  const [rulesOpen, setRulesOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/forecast/alerts', { params: { status: 'open', limit: ALERT_LIMIT } });
      if (res.code === 0) setAlerts(res.data || []);
    } catch { /* 静默 */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  const { submit: handleCheckNow, isSubmitting: checking } = useSubmitGuard(async () => {
    try {
      const res = await api.post('/forecast/alerts/check-now');
      if (res.code === 0) {
        message.success(`检测完成：快照 ${res.data.snapshots_saved} 行，新告警 ${res.data.new_alerts} 条`);
        await load();
      } else message.error(res.message || '检测失败');
    } catch (err) { notifyFetchError(err, '检测失败'); }
  });

  const atLimit = alerts.length === ALERT_LIMIT;
  const { submit: acknowledge, isSubmitting: acking } = useSubmitGuard(async (batch) => {
    let failed = 0;
    for (const alert of batch) {
      try {
        const res = await api.post(`/forecast/alerts/${alert.id}/ack`);
        if (res.code === 0) {
          setAlerts((prev) => prev.filter((a) => a.id !== alert.id));
        } else {
          failed += 1;
          if (batch.length === 1) message.error(res.message || '确认失败');
        }
      } catch (err) {
        failed += 1;
        if (batch.length === 1) notifyFetchError(err, '确认失败');
      }
    }
    if (atLimit) await load();
    if (batch.length > 1) {
      if (failed) message.warning(`${failed} 条没能确认，仍保留在告警列表`);
      else message.success(atLimit ? '本批已知悉' : '全部已知悉');
    }
  });

  const hasCritical = alerts.some((a) => a.level === 'critical');
  const count = `预测告警 ${alerts.length}${atLimit ? '+' : ''} 条`;
  const label = hasCritical ? (
    <>{count}<span className="fc-critical-note"><span>（</span>含告急<span>）</span></span></>
  ) : count;
  const ackLabel = atLimit ? '本批已知悉' : '全部已知悉';
  const adminActions = isAdmin && (
    <>
      <Button size="small" type="text" icon={<LedgerIcon name="settings" />} aria-label="规则" title="规则"
        onClick={() => setRulesOpen(true)} className="ui-control"><span className="brief-action-text">规则</span></Button>
      <Button size="small" type="text" icon={<LedgerIcon name="play" />} aria-label="立即检测" title="立即检测"
        loading={checking} disabled={acking} onClick={handleCheckNow} className="ui-control">
        <span className="brief-action-text">立即检测</span>
      </Button>
    </>
  );

  if (!alerts.length && !isAdmin) return null;
  return (
    <>
      {alerts.length ? (
        <BriefBar icon="alert" label={label} title={hasCritical ? `${count}（含告急）` : count}
          className={hasCritical ? 'fc-alert-bar fc-critical' : 'fc-alert-bar'}
          actions={(
            <>
              <Button size="small" type="text" icon={<LedgerIcon name="checkCircle" />} aria-label={ackLabel}
                title={ackLabel} onClick={() => acknowledge(alerts)} loading={acking} disabled={checking} className="ui-control fc-ack-all">
                <span className="brief-action-text">{ackLabel}</span>
              </Button>
              {adminActions}
            </>
          )}
        >
          <div className="fc-alert-list">
            {alerts.map((a) => (
              <article key={a.id} className={`fc-alert-item${a.level === 'critical' ? ' is-critical' : ''}`}>
                <span className="fc-alert-level">{LEVEL_TAG[a.level]?.label || a.level}</span>
                <strong>{a.title}</strong>
                <Button size="small" icon={<LedgerIcon name="check" />} onClick={() => acknowledge([a])}
                  disabled={acking || checking} className="ui-control">已知悉</Button>
                <div className="fc-alert-detail">
                  {a.message}
                  {a.suggestion && <div>建议：{a.suggestion}</div>}
                </div>
              </article>
            ))}
          </div>
        </BriefBar>
      ) : <div className="fc-alert-admin">{adminActions}</div>}
      {isAdmin && <RulesModal open={rulesOpen} onClose={() => setRulesOpen(false)}
        onCheck={handleCheckNow} checking={checking} acking={acking} />}
    </>
  );
}

export default ForecastAlertBanner;
