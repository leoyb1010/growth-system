import { notifyFetchError } from '../../utils/constants';
import React, { useEffect, useRef, useState } from 'react';
import { fmtInt, fmtRatioPct } from '../../utils/format';
import { Table, Tag, Button, message, Select, Space } from 'antd';

import { cpsApi, cpsBus } from '../../services/cpsService';
import { useAuth } from '../../hooks/useAuth';
import { can } from '../../permissions/ability';
import LedgerIcon from '../ui/LedgerIcon';

// 行情台语义：坏消息一律风险绿系，不用 antd 预设色名（red/orange/blue 都不在色板里，
// 且预设的彩字配淡底在深色下只有 2.4–3.3:1）。走 var(--x) 会命中全站的 tint 约定：
// 浅底 + 墨字，语义靠色相。标签同时改中文——界面上直接印 open/critical 是给自己人看的行话。
const LEVEL_TAG = {
  critical: { color: 'var(--down)', label: '严重' },
  warning:  { color: 'var(--downSoft)', label: '预警' },
  info:     { color: 'var(--graphite)', label: '提示' },
};
const STATUS_TAG = {
  open:   { color: 'var(--down)', label: '未处理' },
  ack:    { color: 'var(--graphite)', label: '已确认' },
  closed: { color: undefined, label: '已关闭' },
};
const RATE_METRICS = ['new_refund_rate', 'renewal_refund_rate', 'after_sale_refund_rate', 'new_terminate_rate'];

// 比率阈值是 0–1 小数；缺失写「—」不写 0（2026-10-17）
function fmtThreshold(metric, value) {
  return RATE_METRICS.includes(metric) ? fmtRatioPct(value, 1) : fmtInt(value);
}

function CpsAlertsTab() {
  const { user } = useAuth();
  const role = user?.role || 'dept_staff';
  const cpsRole = user?.cps_role;
  const isAdmin = can(role, 'cps.admin', cpsRole);

  const [data, setData] = useState([]);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState('open');

  // 2026-08-29 审计 FE-N1：快速切状态时旧响应可能后到，只认最后一次请求
  const fetchSeq = useRef(0);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- fetchData 每次渲染新建，依赖它会每次渲染都重拉；它读的状态就是这里列出的依赖
  useEffect(() => { fetchData(); }, [status]);
  // 卸载即作废在途请求，防卸载后 setState
  useEffect(() => () => { fetchSeq.current += 1; }, []);

  // 回调拿最新的 fetchData（带当前 status），否则切到「已确认」后收到事件会拉回未处理列表（复审 R3）
  const fetchRef = useRef(null);
  useEffect(() => { fetchRef.current = fetchData; });
  useEffect(() => {
    const off = cpsBus.on((event) => {
      if ((event === 'alerts:changed' || event === 'metrics:changed') && fetchRef.current) fetchRef.current();
    });
    return off;
  }, []);

  const fetchData = async () => {
    const my = ++fetchSeq.current;
    setLoading(true);
    try {
      const res = await cpsApi.getAlerts({ status, limit: 200 });
      if (my !== fetchSeq.current) return;
      if (res.code === 0) setData(res.data || []);
      else message.error(res.message || '加载预警失败');
    } catch (e) {
      if (my !== fetchSeq.current) return;
      notifyFetchError(e, '加载预警失败');
    }
    setLoading(false);
  };

  const handleCheckNow = async () => {
    setChecking(true);
    try {
      const res = await cpsApi.checkAlertsNow();
      if (res.code === 0) {
        message.success(`预警检查完成，昨日产生了 ${fmtInt(res.data?.events_count)} 条预警`);
        fetchData();
      } else {
        message.error(res.message || '检查失败');
      }
    } catch (e) { notifyFetchError(e, '预警检查失败'); }
    setChecking(false);
  };

  const handleAck = async (id) => {
    try { await cpsApi.ackAlert(id); message.success('已确认'); fetchData(); }
    catch (e) { notifyFetchError(e, '确认失败'); }
  };

  const columns = [
    { title: '级别', dataIndex: 'level', width: 80, render: v => <Tag color={LEVEL_TAG[v]?.color}>{LEVEL_TAG[v]?.label || v}</Tag> },
    { title: '标题', dataIndex: 'title', ellipsis: true },
    { title: '日期', dataIndex: 'stat_date', width: 110 },
    { title: '渠道', dataIndex: ['channel', 'name'], width: 100 },
    { title: '产品', dataIndex: ['product', 'name'], width: 100 },
    { title: '指标', dataIndex: 'metric', width: 100 },
    { title: '阈值', dataIndex: 'threshold_value', width: 80, render: (value, record) => fmtThreshold(record.metric, value) },
    { title: '状态', dataIndex: 'status', width: 80, render: v => <Tag color={STATUS_TAG[v]?.color}>{STATUS_TAG[v]?.label || v}</Tag> },
    { title: '操作', key: 'actions', width: 100, render: (_, r) => r.status === 'open' && can(role, 'cps.write', cpsRole) ? (
      <Button size="small" type="primary" ghost icon={<LedgerIcon name="check" />} onClick={() => handleAck(r.id)} className="ui-control">确认</Button>
    ) : null },
  ];

  return (
    <div className="ui-page-cpsalertstab">
      <Space style={{ marginBottom: 16 }}>
        <Select value={status} onChange={setStatus} style={{ width: 120 }} className="ui-field">
          <Select.Option value="open">未处理</Select.Option>
          <Select.Option value="ack">已确认</Select.Option>
          <Select.Option value="closed">已关闭</Select.Option>
        </Select>
        {isAdmin && (
          <Button icon={<LedgerIcon name="bolt" />} onClick={handleCheckNow} loading={checking} className="ui-control">
            检查昨日预警
          </Button>
        )}
      </Space>
      <Table columns={columns} dataSource={data} rowKey="id" loading={loading} size="small" pagination={{ pageSize: 20 }} scroll={{ x: 'max-content' }} className="ui-table"/>
    </div>
  );
}

export default CpsAlertsTab;
