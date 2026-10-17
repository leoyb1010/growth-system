import React, { useEffect, useState } from 'react';
import { notifyFetchError } from '../utils/constants';
import { Alert, Button, Card, Col, Descriptions, message, Modal, Row, Select, Space, Steps, Table, Tabs, Tag, Typography } from 'antd';
import EmptyState from '../components/EmptyState';
import PageSkeleton from '../components/ui/PageSkeleton';
import PageHeader from '../components/ui/PageHeader';

import { useAuth } from '../hooks/useAuth';
import LedgerIcon from '../components/ui/LedgerIcon';
import useSubmitGuard from '../hooks/useSubmitGuard';
import { copyText } from '../utils/clipboard';

const { Title, Paragraph, Text } = Typography;

// 状态色按语义：已写入=达成红，失败/拒绝=落后绿，待确认/需补充=浅绿（待办），其余中性
const STATUS_META = {
  received: { color: 'var(--mute)', label: '已接收' },
  parsed: { color: 'var(--upSoft)', label: '已识别' },
  pending_confirm: { color: 'var(--downSoft)', label: '待确认' },
  executed: { color: 'var(--up)', label: '已写入' },
  ambiguous: { color: 'var(--downSoft)', label: '需选择项目' },
  needs_clarification: { color: 'var(--downSoft)', label: '需补充信息' },
  rejected: { color: 'var(--down)', label: '已拒绝' },
  failed: { color: 'var(--down)', label: '失败' },
  pending: { color: 'var(--downSoft)', label: '待确认' },
  reverted: { color: 'var(--mute)', label: '已撤销' },
  expired: { color: 'var(--mute)', label: '已过期' },
};

const INTENT_LABELS = {
  'project.quick_update': '项目进展',
  'action_item.create': '创建行动项',
  'risk_register.create': '记录风险',
  query: '查询记录',
};

const OPERATION_LABELS = INTENT_LABELS;

function StatusTag({ value }) {
  const meta = STATUS_META[value] || { color: 'var(--mute)', label: value || '-' };
  return <Tag color={meta.color}>{meta.label}</Tag>;
}

function IntentTag({ value }) {
  return value ? <Tag>{INTENT_LABELS[value] || value}</Tag> : '-';
}

function MatchSummary({ value }) {
  if (!value) return '-';
  if (value.status === 'matched' && value.candidates?.[0]) {
    const c = value.candidates[0];
    return <span>命中「{c.name}」<Text type="secondary">（匹配置信 {Math.round((c.confidence || 0) * 100)}%）</Text></span>;
  }
  if (value.status === 'ambiguous') {
    return <Space wrap size={[4, 2]}>{(value.candidates || []).slice(0, 3).map(c => <Tag key={c.id}>{c.name} {Math.round((c.confidence || 0) * 100)}%</Tag>)}</Space>;
  }
  if (value.message) return <Text type="secondary">{value.message}</Text>;
  return '-';
}

function PayloadSummary({ value }) {
  if (!value) return '-';
  const items = [];
  if (value.weekly_progress) items.push(['进展', value.weekly_progress]);
  if (value.progress_pct !== undefined) items.push(['进度', `${value.progress_pct}%`]);
  if (value.status) items.push(['状态', value.status]);
  if (value.risk_desc !== undefined) items.push(['风险', value.risk_desc || '暂无']);
  if (value.next_action) items.push(['下一步', value.next_action]);
  if (value.title) items.push(['标题', value.title]);
  if (value.priority) items.push(['优先级', value.priority]);
  if (value.due_date) items.push(['截止', value.due_date]);
  if (!items.length) return '-';
  // 压成一行、长值截断：以前竖排 5 项把每行撑到 140px，20 行日志要滚三屏
  const line = items.map(([k, v]) => `${k}：${String(v).length > 24 ? String(v).slice(0, 24) + '…' : v}`).join(' · ');
  return <span title={items.map(([k, v]) => `${k}：${v}`).join('\n')} style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>{line}</span>;
}

function AgentAdminPage() {
  const { api, user } = useAuth();
  const [bindLoading, setBindLoading] = useState(false);
  const [bindInfo, setBindInfo] = useState(null);
  const [requests, setRequests] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [identities, setIdentities] = useState([]);
  const [loading, setLoading] = useState(false);
  const [filters, setFilters] = useState({ status: undefined });

  const fetchRequests = async () => {
    setLoading(true);
    try {
      const res = await api.get('/agent/requests', { params: { pageSize: 50, status: filters.status } });
      if (res.code === 0) setRequests(res.data.data || []);
    } catch (err) {
      notifyFetchError(err, '获取 Agent 请求失败');
    } finally {
      setLoading(false);
    }
  };

  const fetchDrafts = async () => {
    try {
      const res = await api.get('/agent/drafts', { params: { pageSize: 50 } });
      if (res.code === 0) setDrafts(res.data.data || []);
    } catch (err) {
      notifyFetchError(err, '获取 Agent 草稿失败');
    }
  };

  const fetchIdentities = async () => {
    try {
      const res = await api.get('/agent/identities');
      if (res.code === 0) setIdentities(res.data || []);
    } catch (err) {
      notifyFetchError(err, '获取 Agent 绑定失败');
    }
  };

  const refreshAll = () => {
    fetchRequests();
    fetchDrafts();
    fetchIdentities();
  };

  useEffect(() => {
    refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.status]);

  // 连点会连发两次生成请求，第二次让第一次的码静默作废 ——
  // 用户很可能已经把第一个码复制走了，回头怎么试都绑不上。
  // 用与数据录入台同一套 ref 锁（state 要等下一次渲染，同 tick 内两次点击都会放行）。
  const { submit: startBind, isSubmitting: bindSubmitting } = useSubmitGuard(async () => {
    setBindLoading(true);
    try {
      const res = await api.post('/agent/bind/start');
      if (res.code === 0) {
        setBindInfo(res.data);
        message.success('绑定码已生成');
      }
    } catch (err) {
      notifyFetchError(err, '生成绑定码失败');
    } finally {
      setBindLoading(false);
    }
  });

  const disableIdentity = async (id) => {
    Modal.confirm({
      title: '确认禁用这个 Agent 绑定？',
      content: '禁用后，该外部 Agent 用户将无法继续提交业务输入。',
      onOk: async () => {
        await api.post(`/agent/identities/${id}/disable`);
        message.success('已禁用绑定');
        fetchIdentities();
      }
    });
  };

  const revertDraft = async (id) => {
    Modal.confirm({
      title: '确认撤销这次 Agent 输入？',
      content: '项目更新将按执行前快照恢复；行动项会取消；风险会关闭。此操作会写入审计日志。',
      okText: '确认撤销',
      okButtonProps: { danger: true },
      onOk: async () => {
        await api.post(`/agent/drafts/${id}/revert`);
        message.success('已撤销');
        refreshAll();
      }
    });
  };

  const requestColumns = [
    { title: '时间', dataIndex: 'created_at', width: 170, render: v => new Date(v).toLocaleString('zh-CN') },
    { title: '用户', dataIndex: 'User', width: 120, render: u => u?.name || u?.username || '-' },
    { title: '来源', dataIndex: 'provider', width: 120, render: (v, r) => <span>{v}<br /><Text type="secondary">{r.external_username || r.external_user_id}</Text></span> },
    { title: '状态', dataIndex: 'status', width: 120, render: v => <StatusTag value={v} /> },
    { title: '类型', dataIndex: 'parsed_intent', width: 120, render: v => <IntentTag value={v} /> },
    { title: '用户输入', dataIndex: 'raw_text', width: 320, ellipsis: true },
    { title: '识别内容', dataIndex: 'parsed_payload', width: 300, ellipsis: true, render: v => <PayloadSummary value={v} /> },
    { title: '项目匹配', dataIndex: 'match_result', width: 260, render: v => <MatchSummary value={v} /> },
    { title: '提示', dataIndex: 'error_message', width: 180, ellipsis: true },
  ];

  const draftColumns = [
    { title: '时间', dataIndex: 'created_at', width: 170, render: v => new Date(v).toLocaleString('zh-CN') },
    { title: '状态', dataIndex: 'status', width: 110, render: v => <StatusTag value={v} /> },
    { title: '操作类型', dataIndex: 'operation_type', width: 130, render: v => OPERATION_LABELS[v] || v },
    { title: '目标', width: 110, render: (_, r) => r.target_type ? `${r.target_type}#${r.target_id}` : '-' },
    { title: '确认预览', dataIndex: 'preview_text', ellipsis: true },
    { title: '写入影响', dataIndex: 'Effects', width: 220, render: effects => (effects || []).length ? (effects || []).map(e => <Tag key={e.id} color={e.reverted_at ? undefined : 'var(--upSoft)'}>{e.table_name}#{e.record_id}{e.reverted_at ? ' 已撤销' : ''}</Tag>) : '-' },
    { title: '操作', width: 110, render: (_, r) => <Button size="small" danger icon={<LedgerIcon name="rollback" />} disabled={r.status !== 'executed'} onClick={() => revertDraft(r.id)} className="ui-control">撤销</Button> },
  ];

  const identityColumns = [
    { title: '绑定时间', dataIndex: 'created_at', width: 170, render: v => new Date(v).toLocaleString('zh-CN') },
    { title: '系统用户', dataIndex: 'User', width: 120, render: u => u?.name || u?.username || '-' },
    { title: 'Agent 类型', dataIndex: 'provider', width: 120 },
    { title: '外部用户', width: 180, render: (_, r) => r.external_username || r.external_user_id },
    { title: '状态', dataIndex: 'status', width: 100, render: v => <Tag color={v === 'active' ? 'var(--up)' : 'var(--mute)'}>{v === 'active' ? '已启用' : '已禁用'}</Tag> },
    { title: '最近使用', dataIndex: 'last_used_at', width: 170, render: v => v ? new Date(v).toLocaleString('zh-CN') : '-' },
    { title: '操作', width: 110, render: (_, r) => <Button size="small" danger icon={<LedgerIcon name="trash" />} disabled={r.status !== 'active'} onClick={() => disableIdentity(r.id)} className="ui-control">禁用</Button> },
  ];

  const hermesPrompt = `绑定码：${bindInfo?.code || '<先点击生成绑定码>'}\n系统地址：https://leoyuan.top\n账号：${user?.username || user?.name || '我的账号'}\n请调用 POST https://leoyuan.top/api/agent/bind/complete 完成绑定：\n{\n  "code": "${bindInfo?.code || '<绑定码>'}",\n  "provider": "hermesagent",\n  "external_user_id": "${user?.username || 'user'}-hermesagent",\n  "external_username": "${user?.username || user?.name || 'user'}"\n}\n绑定后保存 agent_token。之后我说业务进展时，调用 /api/agent/inbound；如果我在对话里已经确认项目和内容，可以带 execute_confirmed=true 直接写入非敏感新增进展。涉及进度百分比或状态修改时，必须让我二次确认。`;

  const openclawPrompt = hermesPrompt.replaceAll('hermesagent', 'openclaw').replaceAll('-hermesagent', '-openclaw');

  return (
    <div className={["app-page", 'ui-page-agentadmin'].filter(Boolean).join(' ')}>
      <PageHeader help="agent" title="Agent 输入" subtitle="外部助手以你的权限提交草稿，确认后才写入" />
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={10}>
          <Card title="我的 Agent 绑定" extra={<Button icon={<LedgerIcon name="link" />} loading={bindLoading || bindSubmitting} onClick={startBind} className="ui-control">生成绑定码</Button>} className="ui-card">
            <Paragraph>给 HermesAgent / OpenClaw / Telegram Agent 使用。普通用户只需要复制绑定码或下面的配置 Prompt。Agent 只能使用你的系统权限提交业务输入。</Paragraph>
            {bindInfo && (
              <Descriptions bordered size="small" column={1}>
                <Descriptions.Item label="绑定码"><Text copyable={{ text: bindInfo.code, onCopy: () => message.success('绑定码已复制') }} strong>{bindInfo.code}</Text></Descriptions.Item>
                <Descriptions.Item label="有效期">{bindInfo.expires_in_minutes} 分钟</Descriptions.Item>
                <Descriptions.Item label="推荐输入"><Text copyable>{bindInfo.usage}</Text></Descriptions.Item>
                <Descriptions.Item label="高级输入"><Text copyable>{bindInfo.advanced_usage}</Text></Descriptions.Item>
              </Descriptions>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={14}>
          <Card title="第一次如何配置进自己的 Agent" className="ui-card">
            <Steps size="small" direction="vertical" current={bindInfo ? 1 : 0} items={[
              { title: '生成绑定码', description: '点击左侧按钮，得到 6 位绑定码。' },
              { title: '复制配置 Prompt', description: '把下面 Hermes 或 OpenClaw 的配置 Prompt 发给你的 Agent。' },
              { title: '开始自然语言输入', description: '例如：更新词库项目，今天新增竞品词整理进展，无风险。' },
            ]} />
          </Card>
        </Col>
      </Row>

      <Card style={{ marginTop: 16 }} title="一键复制配置 Prompt" className="ui-card">
        {!bindInfo && <Alert type="info" showIcon message="请先生成绑定码，再复制下面 Prompt。" style={{ marginBottom: 12 }} />}
        <Row gutter={[16, 16]}>
          <Col xs={24} lg={12}>
            <Card size="small" title="HermesAgent" className="ui-card">
              <Paragraph>
                <Button size="small" icon={<LedgerIcon name="copy" />} style={{ marginBottom: 8 }}
                  onClick={() => copyText(hermesPrompt, {
                    onOk: () => message.success('配置 Prompt 已复制'),
                    onFail: (m) => message.error(m),
                  })} className="ui-control">复制 Prompt</Button>
                <Text>{hermesPrompt}</Text>
              </Paragraph>
            </Card>
          </Col>
          <Col xs={24} lg={12}>
            <Card size="small" title="OpenClaw" className="ui-card">
              <Paragraph>
                <Button size="small" icon={<LedgerIcon name="copy" />} style={{ marginBottom: 8 }}
                  onClick={() => copyText(openclawPrompt, {
                    onOk: () => message.success('配置 Prompt 已复制'),
                    onFail: (m) => message.error(m),
                  })} className="ui-control">复制 Prompt</Button>
                <Text>{openclawPrompt}</Text>
              </Paragraph>
            </Card>
          </Col>
        </Row>
      </Card>

      <Card style={{ marginTop: 16 }} title="安全说明" className="ui-card">
        <Space direction="vertical">
          <Text>• 默认以“新增进展”为主，不覆盖项目历史内容。</Text>
          <Text>• 涉及进度百分比或状态修改属于敏感操作，需要二次确认。</Text>
          <Text>• Agent 不具备改代码、部署、删除主数据、改权限能力。</Text>
          <Text>• 写错后可以从这里撤销：项目恢复快照，行动项取消，风险关闭。</Text>
          <Text type="secondary">当前账号：{user?.name || user?.username}</Text>
        </Space>
      </Card>

      <Card style={{ marginTop: 16 }} className="ui-card">
        <Space style={{ marginBottom: 16 }}>
          <Select
            allowClear
            placeholder="状态筛选"
            style={{ width: 180 }}
            value={filters.status}
            onChange={(v) => setFilters(f => ({ ...f, status: v }))}
            options={Object.entries(STATUS_META).map(([value, meta]) => ({ value, label: meta.label }))}
           className="ui-field"/>
          <Button icon={<LedgerIcon name="refresh" />} onClick={refreshAll} className="ui-control">刷新</Button>
        </Space>
        <Tabs
          items={[
            { key: 'requests', label: '输入日志', children: requests.length ? <Table rowKey="id" size="small" loading={loading} columns={requestColumns} dataSource={requests} pagination={{ pageSize: 20 }} scroll={{ x: 'max-content' }}  className="ui-table"/> : loading ? <PageSkeleton variant="list" /> : <EmptyState compact variant="inbox" title="还没有输入日志" reason="绑定完成后，Agent 的每次请求都会记在这里，包括被拒绝的。" /> },
            { key: 'drafts', label: '写入记录 / 回退', children: drafts.length ? <Table rowKey="id" size="small" columns={draftColumns} dataSource={drafts} pagination={{ pageSize: 20 }} scroll={{ x: 'max-content' }}  className="ui-table"/> : loading ? <PageSkeleton variant="list" /> : <EmptyState compact variant="inbox" title="还没有写入记录" reason="Agent 每次调用 /api/agent/inbound 成功后，这里会留一条可回退的记录。" /> },
            { key: 'identities', label: 'Agent 绑定', children: identities.length ? <Table rowKey="id" size="small" columns={identityColumns} dataSource={identities} pagination={{ pageSize: 20 }} scroll={{ x: 'max-content' }}  className="ui-table"/> : loading ? <PageSkeleton variant="list" /> : <EmptyState compact variant="inbox" title="还没有绑定 Agent" reason="点上方「生成绑定码」，把码交给 HermesAgent / OpenClaw 即可完成绑定。" /> },
          ]}
         className="ui-tabs"/>
      </Card>
    </div>
  );
}

export default AgentAdminPage;
