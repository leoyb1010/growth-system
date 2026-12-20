import SurfaceModal from './ui/SurfaceModal';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, List, Tag, Segmented, Tooltip, Form, Input, Switch, Select, message, Empty, Spin } from 'antd';
import PanelModal from './ui/PanelModal';
import EmptyState from './EmptyState';

import { api } from '../hooks/useAuth';
import { notificationApi, tomorrowNineISO } from '../services/notificationApi';
import LedgerIcon from './ui/LedgerIcon';
import MoreMenu from './ui/MoreMenu';
import { notifyFetchError } from '../utils/constants';

const TYPE_LABEL = {
  // 类型是分类不是好坏：一律默认灰标签（不给 color），黑块退役
  forecast_alert: { label: '预测告警' },
  cps_alert: { label: 'CPS' },
  work_reminder: { label: '工作提醒' },
  digest: { label: '周报' },
  weekly_insight: { label: '洞察' },
  system: { label: '系统' },
};
const TYPE_ORDER = ['forecast_alert', 'cps_alert', 'work_reminder', 'digest', 'weekly_insight', 'system'];
const OTHER_TYPE_LABEL = { label: '其他' };
const bucketOf = (type) => (TYPE_LABEL[type] ? type : 'other');
// 通知级别：info 中性、warning 次级风险、critical 风险；不能把 critical 配成达成红
const LEVEL_DOT = { info: 'var(--graphite)', warning: 'var(--downSoft)', critical: 'var(--down)' };

// 为什么是我（后端 reason 枚举，与 iOS 同一契约）；旧数据没有 reason 时不显示标签
export const REASON_LABEL = {
  owner: '负责人',
  collaborator: '协作人',
  manager: '部门负责人',
  threshold: '阈值',
  deadline: '到期',
  digest: '汇总',
  system: '系统',
  mention: '提及',
};

// 邮箱补填提示：本人关掉后不再出现（只存在本机浏览器）
const EMAIL_TIP_KEY = 'leobms.notifEmailTipDismissed';
function readTipDismissed() {
  try { return localStorage.getItem(EMAIL_TIP_KEY) === '1'; } catch (e) { return false; }
}
function writeTipDismissed() {
  try { localStorage.setItem(EMAIL_TIP_KEY, '1'); } catch (e) { /* 隐私模式等：只在本次会话隐藏 */ }
}

const FEEDBACK_LABEL = { useful: '已标记有用', false_alarm: '已标记误报 · 14 天内同类不再提醒', snooze: '3 天内同类不再提醒' };

function muteKeysOf(item) {
  try { return JSON.parse(item.data_json || '{}').mute_keys || []; } catch { return []; }
}

function FeedbackBar({ item, onDone }) {
  const [busy, setBusy] = useState(false);
  if (item.feedback) return <div className="nc-feedback nc-feedback-done">{FEEDBACK_LABEL[item.feedback] || '已反馈'}</div>;
  const canMute = muteKeysOf(item).length > 0;
  const send = async (e, kind) => {
    e.stopPropagation();
    setBusy(true);
    try {
      const res = await api.post(`/notifications/${item.id}/feedback`, { kind });
      if (res.code === 0) onDone(item.id, kind);
      else message.error(res.message || '反馈失败');
    } catch (err) { notifyFetchError(err, '反馈失败'); }
    setBusy(false);
  };
  return (
    <div className="nc-feedback" onClick={(e) => e.stopPropagation()}>
      <button type="button" disabled={busy} onClick={(e) => send(e, 'useful')}>有用</button>
      {canMute && <button type="button" disabled={busy} onClick={(e) => send(e, 'false_alarm')}>误报</button>}
      {canMute && <button type="button" disabled={busy} onClick={(e) => send(e, 'snooze')}>稍后提醒</button>}
    </div>
  );
}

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
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [revision, setRevision] = useState(0);
  const [tipDismissed, setTipDismissed] = useState(readTipDismissed);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoaded(false);
    setLoadError(false);
    setLoading(true);
    api.get('/me/notification-preference').then((res) => {
      if (!active) return;
      if (res.code !== 0 || !res.data) throw new Error();
      form.setFieldsValue({
        email: res.data.email || '',
        daily_summary_opt_in: !!res.data.daily_summary_opt_in,
        email_enabled: !!res.data.email_enabled,
        popo_enabled: res.data.popo_enabled !== false,
        push_enabled: !!res.data.push_enabled,
        digest_enabled: !!res.data.digest_enabled,
        min_level: res.data.min_level || 'info',
      });
      setEffectiveEmail(res.data.effective_email || '');
      setLoaded(true);
    }).catch(() => { if (active) setLoadError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, form, revision]);

  const handleSave = async (values) => {
    if (!loaded || saving) return;
    setSaving(true);
    try {
      const res = await api.put('/me/notification-preference', values);
      if (res.code === 0) {
        message.success('通知偏好已保存');
        onClose();
      } else message.error(res.message || '保存失败');
    } catch (err) {
      notifyFetchError(err, '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SurfaceModal title={<span><LedgerIcon name="settings" style={{ marginRight: 8 }} />通知偏好</span>}
      width="min(380px, calc(100vw - 16px))"
      open={open} onCancel={() => { if (!saving) onClose(); }} okButtonProps={{ disabled: !loaded || saving }} onOk={() => { if (loaded && !saving) form.submit(); }} confirmLoading={saving} okText="保存">
      <Spin spinning={loading}>
        {loaded && !effectiveEmail && !tipDismissed && (
          <div className="alert-strip" role="note" style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ flex: 1 }}>账号未设邮箱，POPO 与邮件都收不到。请联系管理员补充公司邮箱。</span>
            <button type="button" className="link-btn" onClick={() => { writeTipDismissed(); setTipDismissed(true); }}>知道了</button>
          </div>
        )}
        {loadError && <EmptyState compact variant="error" title="获取通知偏好失败"
          extra={<Button onClick={() => setRevision((n) => n + 1)}>重试</Button>} />}
        <Form disabled={!loaded || saving} form={form} layout="vertical" onFinish={handleSave} style={{ marginTop: 8 }} className="ui-form">
          <Form.Item name="daily_summary_opt_in" label="订阅工作日摘要" valuePropName="checked"
            extra="普通成员默认仅站内。订阅后工作日集中发送，POPO 每天最多一条（09:00–18:00）；外部渠道需单独授权。">
            <Switch checkedChildren="订阅" unCheckedChildren="不订阅" />
          </Form.Item>
          <Form.Item name="email" label={<span><LedgerIcon name="mail" style={{ marginRight: 4 }} />接收邮箱（同时是 POPO 账号）</span>}
            extra={effectiveEmail ? `当前生效邮箱：${effectiveEmail}（留空则使用账号邮箱）` : '留空则使用账号邮箱；两者都为空时不发邮件/POPO'}
            rules={[{ type: 'email', message: '邮箱格式不正确' }]}>
            <Input placeholder="name@corp.netease.com" allowClear  className="ui-field"/>
          </Form.Item>
          <Form.Item name="popo_enabled" label="POPO 消息" valuePropName="checked" style={{ marginBottom: 8 }}
            extra="订阅摘要后的发送通道；保存设置不会发送测试或欢迎消息">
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
            ]}  className="ui-field"/>
          </Form.Item>
        </Form>
      </Spin>
    </SurfaceModal>
  );
}

/** 头部铃铛 + 未读角标 + 通知抽屉（3 分钟轮询，后台标签页暂停，与 AI 角标同策略） */
function NotificationCenter({ attention = [] }) {
  const navigate = useNavigate();
  const [unread, setUnread] = useState(0);
  const attnItems = (attention || []).filter((a) => a && a.count > 0);
  const attnTotal = unread + attnItems.reduce((n, a) => n + (Number(a.count) || 0), 0);
  const [open, setOpen] = useState(false);
  const [prefOpen, setPrefOpen] = useState(false);
  const [list, setList] = useState(null);
  const [revision, setRevision] = useState(0);
  const unreadRequest = useRef(0);
  const [filter, setFilter] = useState('all');
  const [typeFilter, setTypeFilter] = useState('all');
  const [markingType, setMarkingType] = useState(false);

  const refreshUnread = useCallback(() => {
    const request = ++unreadRequest.current;
    api.get('/notifications/unread-count').then((res) => {
      if (request === unreadRequest.current && res.code === 0) setUnread(res.data.count || 0);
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

  const listLoading = !list || list.filter !== filter || list.revision !== revision;
  const items = useMemo(() => (listLoading ? [] : list.items), [listLoading, list]);
  const retryList = () => setRevision((n) => n + 1);

  useEffect(() => {
    if (!open) { setList(null); return; }
    let active = true;
    const fetchList = async () => {
      try {
        const res = filter === 'archived'
          ? await notificationApi.list({ archived_only: 1, limit: 50 })
          : await api.get('/notifications', { params: { unread_only: filter === 'unread' ? 1 : 0, limit: 50 } });
        if (res.code !== 0 || !Array.isArray(res.data?.items)) throw new Error();
        if (active) setList({ filter, revision, items: res.data.items });
      } catch {
        if (active) setList({ filter, revision, items: [], error: true });
      }
    };
    fetchList();
    return () => { active = false; };
  }, [open, filter, revision]);

  // 切页期间写入成功时重新读取当前筛选，避免旧快照覆盖写入结果。
  const currentView = useRef(null);
  const view = useMemo(() => ({ open, filter, revision }), [open, filter, revision]);
  useEffect(() => {
    currentView.current = view;
    return () => { currentView.current = null; };
  }, [view]);
  const updateItems = (change) => {
    if (currentView.current !== view || listLoading) {
      retryList();
      return;
    }
    setList((prev) => prev && { ...prev, items: change(prev.items) });
  };

  const applyRead = (id, patch = {}) => {
    updateItems((prev) => filter === 'unread'
      ? prev.filter((x) => x.id !== id)
      : prev.map((x) => x.id === id ? { ...x, ...patch, read_at: x.read_at || new Date().toISOString() } : x));
    refreshUnread();
  };
  const markRead = async (item) => {
    try {
      const res = await notificationApi.markRead(item.id);
      if (res.code !== 0) throw res;
      applyRead(item.id);
    } catch (err) { notifyFetchError(err, '操作失败'); }
  };

  const handleClick = (item) => {
    if (!item.read_at) markRead(item);
    if (item.link) {
      setOpen(false);
      navigate(item.link);
    }
  };

  const handleFeedback = (id, kind) => applyRead(id, { feedback: kind });

  // 稍后 / 归档 / 取消归档：成功后从当前列表移走（稍后到期会回到列表顶部，归档在「已归档」里）
  const moveOut = async (item, run, okText, failText) => {
    try {
      const res = await run();
      if (res && res.code === 0) {
        updateItems((prev) => prev.filter((x) => x.id !== item.id));
        refreshUnread();
        message.success(okText);
      } else message.error((res && res.message) || failText);
    } catch (err) { notifyFetchError(err, failText); }
  };
  const snoozeHour = (item) => moveOut(item, () => notificationApi.snooze(item.id, { minutes: 60 }), '1 小时后再提醒', '稍后提醒设置失败');
  const snoozeTomorrow = (item) => moveOut(item, () => notificationApi.snooze(item.id, { until: tomorrowNineISO() }), '明天 9:00 再提醒', '稍后提醒设置失败');
  const archiveItem = (item) => moveOut(item, () => notificationApi.archive(item.id), '已归档', '归档失败');
  const unarchiveItem = (item) => moveOut(item, () => notificationApi.unarchive(item.id), '已移回收件箱', '取消归档失败');

  const handleReadAll = async () => {
    try {
      const res = await api.post('/notifications/read-all');
      if (res.code !== 0) throw res;
      ++unreadRequest.current;
      updateItems((prev) => filter === 'unread' ? [] : prev.map((x) => ({ ...x, read_at: x.read_at || new Date().toISOString() })));
      setUnread(0);
    } catch (err) { notifyFetchError(err, '操作失败'); }
  };

  const typeStats = useMemo(() => {
    const counts = new Map();
    const unreads = new Map();
    let totalUnread = 0;
    for (const it of items) {
      const b = bucketOf(it.type);
      counts.set(b, (counts.get(b) || 0) + 1);
      if (!it.read_at) {
        totalUnread += 1;
        unreads.set(b, (unreads.get(b) || 0) + 1);
      }
    }
    const pills = [{ key: 'all', label: '全部分类', count: items.length, unread: totalUnread }];
    for (const k of TYPE_ORDER) {
      if (counts.get(k)) pills.push({ key: k, label: TYPE_LABEL[k].label, count: counts.get(k), unread: unreads.get(k) || 0 });
    }
    if (counts.get('other')) {
      pills.push({ key: 'other', label: OTHER_TYPE_LABEL.label, count: counts.get('other'), unread: unreads.get('other') || 0 });
    }
    return { pills, counts, unreads };
  }, [items]);

  const effectiveTypeFilter = typeFilter === 'all' || typeStats.counts.get(typeFilter) ? typeFilter : 'all';
  const displayedItems = useMemo(() => {
    if (effectiveTypeFilter === 'all') return items;
    return items.filter((it) => bucketOf(it.type) === effectiveTypeFilter);
  }, [items, effectiveTypeFilter]);

  const canMarkTypeRead = filter !== 'archived'
    && effectiveTypeFilter !== 'all'
    && effectiveTypeFilter !== 'other'
    && (typeStats.unreads.get(effectiveTypeFilter) || 0) > 0;

  const handleReadType = async () => {
    if (!canMarkTypeRead || markingType) return;
    const targetType = effectiveTypeFilter;
    setMarkingType(true);
    try {
      const res = await notificationApi.readByType(targetType);
      if (res.code !== 0) throw res;
      const nowIso = new Date().toISOString();
      updateItems((prev) => (filter === 'unread'
        ? prev.filter((x) => x.type !== targetType)
        : prev.map((x) => (x.type === targetType ? { ...x, read_at: x.read_at || nowIso } : x))));
      refreshUnread();
      const label = TYPE_LABEL[targetType]?.label || targetType;
      const marked = Number(res.data?.marked);
      message.success(Number.isFinite(marked) ? `已将 ${marked} 条${label}通知标为已读` : `已将${label}标为已读`);
      if (filter === 'unread') setTypeFilter('all');
    } catch (err) {
      notifyFetchError(err, '按类标为已读失败');
    } finally {
      setMarkingType(false);
    }
  };

  return (
    <>
      {/* 关注中心：一个数字 = 未读通知 + 待处理（风险/到期/超期，看过即消后的）。
          以前铃铛 27、侧栏 10+6、副驾驶 2 三处各说各的，用户不知道该看哪个。 */}
      <Tooltip title="关注中心：未读通知与待处理">
        <button type="button" className={`topbar-attn ${attnTotal > 0 ? 'topbar-attn-on' : ''}`} onClick={() => { if (!open) { retryList(); setOpen(true); } }} aria-label="关注中心">
          <LedgerIcon name="bell" />
          <span>关注</span>
          {attnTotal > 0 && <b>{attnTotal > 99 ? '99+' : attnTotal}</b>}
        </button>
      </Tooltip>

      <PanelModal
        title={<span><LedgerIcon name="bell" style={{ marginRight: 8 }} />通知中心{unread > 0 ? ` · ${unread} 条未读` : ''}</span>}
        width="min(380px, calc(100vw - 16px))"
        open={open}
        onClose={() => setOpen(false)}
        extra={
          <div style={{ display: 'flex', gap: 4 }}>
            <Tooltip title="全部已读"><Button size="small" type="text" aria-label="全部标为已读" icon={<LedgerIcon name="check" />} onClick={handleReadAll} disabled={!unread}  className="ui-control"/></Tooltip>
            <Tooltip title="通知偏好"><Button aria-label="通知偏好" size="small" type="text" icon={<LedgerIcon name="settings" />} onClick={() => setPrefOpen(true)}  className="ui-control"/></Tooltip>
          </div>
        }
      >
        {attnItems.length > 0 && (
          <div className="attn-block">
            <div className="attn-h">待处理</div>
            {attnItems.map((a) => (
              <div className="attn-row" key={a.key} role="button" tabIndex={0}
                onClick={() => { setOpen(false); a.onGo && a.onGo(); }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(false); a.onGo && a.onGo(); } }}>
                <i style={{ background: `var(--${a.tone || 'down'})` }} />
                <b>{a.count}</b>
                <span>{a.label}</span>
                <em>{a.hint || ''}</em>
                <u>去处理 →</u>
              </div>
            ))}
          </div>
        )}
        <Segmented block size="small" value={filter} onChange={(v) => { setFilter(v); setTypeFilter('all'); }}
          options={[{ label: '全部', value: 'all' }, { label: '未读', value: 'unread' }, { label: '已归档', value: 'archived' }]}
          style={{ marginBottom: 10 }}  className="ui-field"/>
        {!listLoading && !list?.error && items.length > 0 && typeStats.pills.length > 2 && (
          <div className="nc-type-bar" role="group" aria-label="按类型筛选">
            {typeStats.pills.map((p) => {
              const active = effectiveTypeFilter === p.key;
              return (
                <button
                  type="button"
                  key={p.key}
                  className={active ? 'nc-type-pill nc-type-pill-on' : 'nc-type-pill'}
                  aria-pressed={active}
                  onClick={() => setTypeFilter(p.key)}
                >
                  {p.label}
                  {p.unread > 0 && filter !== 'archived' && <span className="nc-type-cnt">{p.unread}</span>}
                </button>
              );
            })}
            {canMarkTypeRead && (
              <button
                type="button"
                className="nc-type-read"
                disabled={markingType}
                onClick={handleReadType}
                aria-label={`将${TYPE_LABEL[effectiveTypeFilter]?.label || ''}标为已读`}
              >
                本类已读
              </button>
            )}
          </div>
        )}
        <Spin spinning={listLoading}>
          {listLoading ? <div role="status">正在加载通知…</div> : list.error ? (
            <EmptyState compact variant="error" title="获取通知列表失败"
              extra={<Button onClick={retryList}>重试</Button>} />
          ) : items.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={filter === 'unread' ? '没有未读通知' : filter === 'archived' ? '没有已归档的通知' : '还没有通知：风险、预测告警和每日摘要到了会出现在这里'} style={{ marginTop: 48 }} />
          ) : (
            <List
              dataSource={displayedItems}
              renderItem={(item) => {
                const t = TYPE_LABEL[item.type] || OTHER_TYPE_LABEL;
                const reason = REASON_LABEL[item.reason];
                const archived = !!item.archived_at;
                const count = Number(item.digest_count) || 1;
                return (
                  <List.Item onClick={() => handleClick(item)} data-testid={`nc-item-${item.id}`}
                    className={item.critical ? 'nc-item nc-item-critical' : 'nc-item'}
                    style={{
                      cursor: 'pointer', padding: '10px 4px 10px 6px', opacity: item.read_at ? 0.62 : 1, alignItems: 'flex-start',
                      // critical：风险色细边条（图形色，只做边条不做文字色）；非 critical 留透明边，行内对齐不跳
                      borderLeft: item.critical ? '2px solid var(--down)' : '2px solid transparent',
                    }}>
                    <div style={{ display: 'flex', gap: 10, width: '100%' }}>
                      <span aria-hidden="true" style={{ marginTop: 7, width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: item.read_at ? 'var(--line)' : (LEVEL_DOT[item.level] || LEVEL_DOT.info) }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <button type="button" onClick={(e) => { e.stopPropagation(); handleClick(item); }}
                            aria-label={`${item.read_at ? '' : '未读：'}${item.title}`}
                            style={{ background: 'transparent', border: 0, padding: 0, font: 'inherit', textAlign: 'left', cursor: 'pointer', fontSize: 'var(--fs-4)', fontWeight: item.read_at ? 500 : 700, color: 'var(--ink)', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.title}
                          </button>
                          {item.critical && <span className="sr-only">关键告警</span>}
                          {reason && (
                            <Tooltip title="推送原因">
                              <Tag aria-label={`原因：${reason}`} style={{ margin: 0, fontSize: 'var(--fs-6)', lineHeight: '18px' }}>{reason}</Tag>
                            </Tooltip>
                          )}
                          <Tag color={t.color} style={{ margin: 0, fontSize: 'var(--fs-6)', lineHeight: '18px' }}>{t.label}</Tag>
                          <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} role="presentation">
                            <MoreMenu label={`操作：${item.title}`} items={[
                              { key: 'read', label: '标为已读', hidden: !!item.read_at, onClick: () => markRead(item) },
                              { key: 'snooze_1h', label: '稍后 1 小时', hidden: archived, onClick: () => snoozeHour(item) },
                              { key: 'snooze_tomorrow', label: '明天 9:00', hidden: archived, onClick: () => snoozeTomorrow(item) },
                              archived
                                ? { key: 'unarchive', label: '移回收件箱', onClick: () => unarchiveItem(item) }
                                : { key: 'archive', label: '归档', onClick: () => archiveItem(item) },
                            ]} />
                          </span>
                        </div>
                        {item.body && <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginTop: 3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{item.body}</div>}
                        <div style={{ fontSize: 'var(--fs-6)', color: 'var(--faint)', marginTop: 3 }}>
                          {timeAgo(item.created_at)}
                          {count > 1 && <span className="nc-digest-count"> · 共 {count} 条</span>}
                        </div>
                        {item.type !== 'system' && <FeedbackBar item={item} onDone={handleFeedback} />}
                      </div>
                    </div>
                  </List.Item>
                );
              }}
            />
          )}
        </Spin>
      </PanelModal>

      {prefOpen && <PreferenceModal open onClose={() => setPrefOpen(false)} />}
    </>
  );
}

export default NotificationCenter;
