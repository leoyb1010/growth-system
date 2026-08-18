import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, Drawer, List, Tag, Segmented, Tooltip, Modal, Form, Input, Switch, Select, message, Empty, Spin } from 'antd';
import { BellOutlined, SettingOutlined, CheckOutlined, MailOutlined } from '@ant-design/icons';
import { api } from '../hooks/useAuth';

const TYPE_LABEL = {
  forecast_alert: { label: '预测告警', color: 'var(--graphite)' },
  cps_alert: { label: 'CPS', color: 'var(--graphite)' },
  digest: { label: '周报', color: 'var(--graphite)' },
  work_reminder: { label: '工作提醒', color: 'var(--graphite)' },
  system: { label: '系统', color: 'var(--mute)' },
};
// 通知级别：info 中性、warning 次级风险、critical 风险；不能把 critical 配成达成红
const LEVEL_DOT = { info: 'var(--graphite)', warning: 'var(--downSoft)', critical: 'var(--down)' };

function timeAgo(iso) {
  if (!iso) return '';
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} 小时前`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d} 天前`;
  return String(iso).slice(0, 10);
}

/** 通知偏好设置弹窗：邮箱 + 通道开关 + 最低级别 */
function PreferenceModal({ open, onClose }) {
  const [form] = Form.useForm();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [effectiveEmail, setEffectiveEmail] = useState('');

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    api.get('/me/notification-preference').then((res) => {
      if (res.code === 0) {
        form.setFieldsValue({
          email: res.data.email || '',
          email_enabled: !!res.data.email_enabled,
          popo_enabled: res.data.popo_enabled !== false,
          push_enabled: !!res.data.push_enabled,
          digest_enabled: !!res.data.digest_enabled,
          min_level: res.data.min_level || 'info',
        });
        setEffectiveEmail(res.data.effective_email || '');
      }
    }).catch(() => message.error('获取通知偏好失败')).finally(() => setLoading(false));
  }, [open, form]);

  const handleSave = async (values) => {
    setSaving(true);
    try {
      const res = await api.put('/me/notification-preference', values);
      if (res.code === 0) {
        message.success('通知偏好已保存');
        onClose();
      } else message.error(res.message || '保存失败');
    } catch (err) {
      message.error(err.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={<span><SettingOutlined style={{ marginRight: 8 }} />通知偏好</span>}
      open={open} onCancel={onClose} onOk={() => form.submit()} confirmLoading={saving} okText="保存">
      <Spin spinning={loading}>
        <Form form={form} layout="vertical" onFinish={handleSave} style={{ marginTop: 8 }}>
          <Form.Item name="email" label={<span><MailOutlined style={{ marginRight: 4 }} />接收邮箱（同时是 POPO 账号）</span>}
            extra={effectiveEmail ? `当前生效邮箱：${effectiveEmail}（留空则使用账号邮箱）` : '留空则使用账号邮箱；两者都为空时不发邮件/POPO'}
            rules={[{ type: 'email', message: '邮箱格式不正确' }]}>
            <Input placeholder="name@corp.netease.com" allowClear />
          </Form.Item>
          <Form.Item name="popo_enabled" label="POPO 消息" valuePropName="checked" style={{ marginBottom: 8 }}
            extra="机器人私聊推送；需先在 POPO 里添加过本系统机器人">
            <Switch checkedChildren="开" unCheckedChildren="关" />
          </Form.Item>
          <Form.Item name="email_enabled" label="邮件通知" valuePropName="checked" style={{ marginBottom: 8 }}>
            <Switch checkedChildren="开" unCheckedChildren="关" />
          </Form.Item>
          <Form.Item name="push_enabled" label="App 推送（iOS）" valuePropName="checked" style={{ marginBottom: 8 }}>
            <Switch checkedChildren="开" unCheckedChildren="关" />
          </Form.Item>
          <Form.Item name="digest_enabled" label="经营预测周报（每周一）" valuePropName="checked" style={{ marginBottom: 8 }}>
            <Switch checkedChildren="开" unCheckedChildren="关" />
          </Form.Item>
          <Form.Item name="min_level" label="接收的最低级别" style={{ marginBottom: 0 }}>
            <Select options={[
              { value: 'info', label: '全部（含普通消息）' },
              { value: 'warning', label: '仅预警及以上' },
              { value: 'critical', label: '仅告急' },
            ]} />
          </Form.Item>
        </Form>
      </Spin>
    </Modal>
  );
}

/** 头部铃铛 + 未读角标 + 通知抽屉（3 分钟轮询，后台标签页暂停，与 AI 角标同策略） */
function NotificationCenter() {
  const navigate = useNavigate();
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const [prefOpen, setPrefOpen] = useState(false);
  const [items, setItems] = useState([]);
  const [listLoading, setListLoading] = useState(false);
  const [filter, setFilter] = useState('all');

  const refreshUnread = useCallback(() => {
    api.get('/notifications/unread-count').then((res) => {
      if (res.code === 0) setUnread(res.data.count || 0);
    }).catch(() => { /* 静默 */ });
  }, []);

  useEffect(() => {
    let timer = null;
    const start = () => { if (!timer) { refreshUnread(); timer = setInterval(refreshUnread, 180000); } };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    const onVisibility = () => { document.hidden ? stop() : start(); };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility); };
  }, [refreshUnread]);

  const loadList = useCallback(async (f) => {
    setListLoading(true);
    try {
      const res = await api.get('/notifications', { params: { unread_only: f === 'unread' ? 1 : 0, limit: 50 } });
      if (res.code === 0) setItems(res.data.items || []);
    } catch { /* 静默 */ }
    setListLoading(false);
  }, []);

  useEffect(() => { if (open) loadList(filter); }, [open, filter, loadList]);

  const handleClick = async (item) => {
    if (!item.read_at) {
      api.post(`/notifications/${item.id}/read`).then(() => refreshUnread()).catch(() => {});
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, read_at: new Date().toISOString() } : x)));
    }
    if (item.link) {
      setOpen(false);
      navigate(item.link);
    }
  };

  const handleReadAll = async () => {
    try {
      await api.post('/notifications/read-all');
      setItems((prev) => prev.map((x) => ({ ...x, read_at: x.read_at || new Date().toISOString() })));
      setUnread(0);
    } catch { message.error('操作失败'); }
  };

  return (
    <>
      <Tooltip title="通知中心">
        <Badge count={unread} size="small" overflowCount={99}>
          <Button type="text" icon={<BellOutlined />} onClick={() => setOpen(true)} style={{ fontSize: 16 }} />
        </Badge>
      </Tooltip>

      <Drawer
        title={<span><BellOutlined style={{ marginRight: 8 }} />通知中心{unread > 0 ? ` · ${unread} 条未读` : ''}</span>}
        placement="right"
        width={Math.min(420, typeof window !== 'undefined' ? window.innerWidth - 24 : 420)}
        open={open}
        onClose={() => setOpen(false)}
        extra={
          <div style={{ display: 'flex', gap: 4 }}>
            <Tooltip title="全部已读"><Button size="small" type="text" icon={<CheckOutlined />} onClick={handleReadAll} disabled={!unread} /></Tooltip>
            <Tooltip title="通知偏好"><Button size="small" type="text" icon={<SettingOutlined />} onClick={() => setPrefOpen(true)} /></Tooltip>
          </div>
        }
      >
        <Segmented block size="small" value={filter} onChange={setFilter}
          options={[{ label: '全部', value: 'all' }, { label: '未读', value: 'unread' }]}
          style={{ marginBottom: 12 }} />
        <Spin spinning={listLoading}>
          {items.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={filter === 'unread' ? '没有未读通知' : '暂无通知'} style={{ marginTop: 48 }} />
          ) : (
            <List
              dataSource={items}
              renderItem={(item) => {
                const t = TYPE_LABEL[item.type] || TYPE_LABEL.system;
                return (
                  <List.Item onClick={() => handleClick(item)}
                    style={{ cursor: 'pointer', padding: '10px 4px', opacity: item.read_at ? 0.62 : 1, alignItems: 'flex-start' }}>
                    <div style={{ display: 'flex', gap: 10, width: '100%' }}>
                      <span style={{ marginTop: 7, width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: item.read_at ? 'var(--line)' : (LEVEL_DOT[item.level] || LEVEL_DOT.info) }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{ fontSize: 13, fontWeight: item.read_at ? 500 : 700, color: 'var(--ink)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.title}</span>
                          <Tag color={t.color} style={{ margin: 0, fontSize: 11, lineHeight: '18px' }}>{t.label}</Tag>
                        </div>
                        {item.body && <div style={{ fontSize: 12, color: 'var(--dim)', marginTop: 3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{item.body}</div>}
                        <div style={{ fontSize: 11, color: 'var(--faint)', marginTop: 3 }}>{timeAgo(item.created_at)}</div>
                      </div>
                    </div>
                  </List.Item>
                );
              }}
            />
          )}
        </Spin>
      </Drawer>

      <PreferenceModal open={prefOpen} onClose={() => setPrefOpen(false)} />
    </>
  );
}

export default NotificationCenter;
