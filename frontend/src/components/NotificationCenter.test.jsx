import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * 通知中心（2026-10 通知改造 §5.1）
 *  ① 每条显示 reason 小标签、critical 风险色细边条（+ 读屏文字）、digest_count>1 显示「共 N 条」
 *  ② 操作：标为已读 / 稍后 1 小时 / 明天 9:00 / 归档；筛选「已归档」可移回收件箱
 *  ③ 通知偏好顶部：本人无邮箱时显示一次性可关闭提示（localStorage 记关闭）
 *  ④ 闭环页提醒成效表：连续低阅读率标「建议合并或停发」，用风险文字档
 */
const h = vi.hoisted(() => ({
  api: null, navigate: vi.fn(), success: vi.fn(), error: vi.fn(),
}));

vi.mock('../services/notificationApi', () => ({
  notificationApi: new Proxy({}, { get: (_t, k) => (...a) => h.api[k](...a) }),
  tomorrowNineISO: () => '2026-10-18T01:00:00.000Z',
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => h.navigate }));
// 原有接口仍走 api（UI 契约钉住了这些调用），新接口走 notificationApi；两者都转到同一组 mock
vi.mock('../hooks/useAuth', () => ({
  api: {
    get: (url, opts) => (url === '/me/notification-preference' ? h.api.getPreference()
      : url === '/notifications/unread-count' ? h.api.unreadCount() : h.api.list(opts && opts.params)),
    post: (url, body) => {
      const m = url.match(/^\/notifications\/(\d+)\/(read|feedback)$/);
      if (m) return m[2] === 'read' ? h.api.markRead(Number(m[1])) : h.api.feedback(Number(m[1]), body && body.kind);
      return h.api.readAll();
    },
    put: (_url, values) => h.api.updatePreference(values),
  },
}));
vi.mock('./ui/LedgerIcon', () => ({ default: () => null }));
vi.mock('./ui/PanelModal', () => ({
  default: ({ open, title, extra, children }) => (open ? <div role="dialog"><div>{title}</div>{extra}{children}</div> : null),
}));
vi.mock('./ui/SurfaceModal', () => ({
  default: ({ open, title, children, onOk, onCancel, okButtonProps }) => (open ? <div role="dialog" aria-label="通知偏好弹窗"><div>{title}</div>{children}<button onClick={onOk} {...okButtonProps}>保存</button><button onClick={onCancel}>关闭偏好</button></div> : null),
}));
vi.mock('./ui/MoreMenu', () => ({
  default: ({ items, label }) => (
    <div role="menu" aria-label={label}>
      {items.filter((it) => it && !it.hidden).map((it) => (
        <button type="button" role="menuitem" key={it.key} onClick={it.onClick}>{it.label}</button>
      ))}
    </div>
  ),
}));
vi.mock('antd', () => {
  const Form = ({ children }) => <form>{children}</form>;
  Form.Item = ({ children, label }) => <div>{label}{children}</div>;
  const stableForm = { setFieldsValue: () => {}, submit: () => {} }; // 与 antd 一样跨渲染稳定
  Form.useForm = () => [stableForm];
  const List = ({ dataSource, renderItem }) => <ul>{dataSource.map((it) => <React.Fragment key={it.id}>{renderItem(it)}</React.Fragment>)}</ul>;
  List.Item = ({ children, onClick, className, style, ...rest }) => <li className={className} style={style} onClick={onClick} data-testid={rest['data-testid']}>{children}</li>;
  const Empty = ({ description }) => <div>{description}</div>;
  Empty.PRESENTED_IMAGE_SIMPLE = null;
  return {
    Form,
    List,
    Empty,
    Button: ({ children, onClick, 'aria-label': al, disabled }) => <button type="button" aria-label={al} onClick={onClick} disabled={disabled}>{children}</button>,
    Tag: ({ children, 'aria-label': al }) => <span className="tag" aria-label={al}>{children}</span>,
    Tooltip: ({ children }) => children,
    Segmented: ({ options, value, onChange }) => (
      <div>{options.map((o) => <button type="button" key={o.value} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>)}</div>
    ),
    Input: () => <input />,
    Switch: () => null,
    Select: () => null,
    Spin: ({ children }) => <div>{children}</div>,
    message: { success: (...a) => h.success(...a), error: (...a) => h.error(...a), warning: () => {} },
  };
});

import NotificationCenter from './NotificationCenter';
import NotificationEffectiveness from './insights/NotificationEffectiveness';

const ITEMS = [
  { id: 1, type: 'cps_alert', level: 'critical', title: '客诉红线越线', body: 'b1', reason: 'threshold', critical: true, digest_count: 1, created_at: new Date().toISOString(), read_at: null, archived_at: null, snoozed_until: null },
  { id: 2, type: 'forecast_alert', level: 'warning', title: '预测告警汇总', body: 'b2', reason: 'manager', critical: false, digest_count: 3, created_at: new Date().toISOString(), read_at: null, archived_at: null, snoozed_until: null },
  { id: 3, type: 'system', level: 'info', title: '旧通知', body: '', reason: null, critical: false, digest_count: 1, created_at: new Date().toISOString(), read_at: new Date().toISOString(), archived_at: null, snoozed_until: null },
];

function mockApi(overrides = {}) {
  h.api = {
    unreadCount: vi.fn(() => Promise.resolve({ code: 0, data: { count: 2 } })),
    list: vi.fn((params) => Promise.resolve({ code: 0, data: { items: params && params.archived_only ? [{ ...ITEMS[0], id: 9, title: '已归档的', archived_at: new Date().toISOString() }] : ITEMS } })),
    markRead: vi.fn(() => Promise.resolve({ code: 0 })),
    readAll: vi.fn(() => Promise.resolve({ code: 0 })),
    readByType: vi.fn((type) => Promise.resolve({ code: 0, data: { marked: 1, type } })),
    feedback: vi.fn(() => Promise.resolve({ code: 0 })),
    snooze: vi.fn(() => Promise.resolve({ code: 0, data: {} })),
    archive: vi.fn(() => Promise.resolve({ code: 0, data: {} })),
    unarchive: vi.fn(() => Promise.resolve({ code: 0, data: {} })),
    getPreference: vi.fn(() => Promise.resolve({ code: 0, data: { effective_email: '', email: '', min_level: 'info' } })),
    updatePreference: vi.fn(() => Promise.resolve({ code: 0, data: {} })),
    effectiveness: vi.fn(() => Promise.resolve({ code: 0, data: { days: 30, threshold_pct: 15, weeks: 4, rows: [], suggestions: [] } })),
    ...overrides,
  };
}

async function openCenter() {
  render(<NotificationCenter />);
  await act(async () => { fireEvent.click(screen.getByLabelText('关注中心')); });
  await waitFor(() => expect(screen.getByText('客诉红线越线')).toBeTruthy());
}

beforeEach(() => {
  mockApi();
  h.success.mockClear(); h.error.mockClear(); h.navigate.mockClear();
  try { localStorage.clear(); } catch (e) { /* ignore */ }
});
afterEach(() => { cleanup(); });

test('① reason 标签、critical 细边条与读屏文字、「共 N 条」', async () => {
  await openCenter();
  expect(screen.getByLabelText('原因：阈值').textContent).toBe('阈值');
  expect(screen.getByLabelText('原因：部门负责人').textContent).toBe('部门负责人');
  expect(screen.queryByLabelText(/原因：.*系统/)).toBeNull();
  const crit = screen.getByTestId('nc-item-1');
  expect(crit.className).toMatch(/nc-item-critical/);
  expect(crit.style.borderLeft).toMatch(/var\(--down\)/);
  expect(crit.textContent).toMatch(/关键告警/);
  expect(screen.getByTestId('nc-item-2').className).not.toMatch(/critical/);
  expect(screen.getByTestId('nc-item-2').textContent).toMatch(/共 3 条/);
  expect(screen.getByTestId('nc-item-1').textContent).not.toMatch(/共 1 条/);
  // 标题是可聚焦按钮，键盘可达
  expect(screen.getByRole('button', { name: '未读：客诉红线越线' })).toBeTruthy();
  expect(screen.getByRole('menu', { name: '操作：客诉红线越线' })).toBeTruthy();
});

test('② 稍后 1 小时 / 明天 9:00 / 归档 调用对应接口并移出列表；标为已读', async () => {
  await openCenter();
  const menu = (title) => screen.getByRole('menu', { name: `操作：${title}` });
  await act(async () => { fireEvent.click(menu('客诉红线越线').querySelector('button')); });
  expect(h.api.markRead).toHaveBeenCalledWith(1);

  const btn = (title, label) => [...menu(title).querySelectorAll('button')].find((b) => b.textContent === label);
  await act(async () => { fireEvent.click(btn('客诉红线越线', '稍后 1 小时')); });
  expect(h.api.snooze).toHaveBeenCalledWith(1, { minutes: 60 });
  expect(screen.queryByText('客诉红线越线')).toBeNull();

  await act(async () => { fireEvent.click(btn('预测告警汇总', '明天 9:00')); });
  expect(h.api.snooze).toHaveBeenLastCalledWith(2, { until: '2026-10-18T01:00:00.000Z' });

  await act(async () => { fireEvent.click(btn('旧通知', '归档')); });
  expect(h.api.archive).toHaveBeenCalledWith(3);
  expect(screen.queryByText('旧通知')).toBeNull();
  // 已读的通知不再出现「标为已读」
  expect(h.navigate).not.toHaveBeenCalled();
});

test('② 筛选「已归档」走 archived_only，并可移回收件箱', async () => {
  await openCenter();
  await act(async () => { fireEvent.click(screen.getByText('已归档')); });
  await waitFor(() => expect(screen.getByText('已归档的')).toBeTruthy());
  expect(h.api.list).toHaveBeenLastCalledWith({ archived_only: 1, limit: 50 });
  const m = screen.getByRole('menu', { name: '操作：已归档的' });
  expect(m.textContent).not.toMatch(/稍后/);
  await act(async () => { fireEvent.click([...m.querySelectorAll('button')].find((b) => b.textContent === '移回收件箱')); });
  expect(h.api.unarchive).toHaveBeenCalledWith(9);
});

test('③ 无邮箱：通知偏好顶部显示一次性提示，关闭后写入 localStorage 且不再显示', async () => {
  await openCenter();
  await act(async () => { fireEvent.click(screen.getByLabelText('通知偏好')); });
  await waitFor(() => expect(screen.getByText(/账号未设邮箱/)).toBeTruthy());
  await act(async () => { fireEvent.click(screen.getByText('知道了')); });
  expect(screen.queryByText(/账号未设邮箱/)).toBeNull();
  expect(localStorage.getItem('leobms.notifEmailTipDismissed')).toBe('1');
  cleanup();
  await openCenter();
  await act(async () => { fireEvent.click(screen.getByLabelText('通知偏好')); });
  await waitFor(() => expect(h.api.getPreference).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(/账号未设邮箱/)).toBeNull();
});

test('③ 有邮箱：不显示补邮箱提示', async () => {
  mockApi({ getPreference: vi.fn(() => Promise.resolve({ code: 0, data: { effective_email: 'a@corp.example', email: '' } })) });
  await openCenter();
  await act(async () => { fireEvent.click(screen.getByLabelText('通知偏好')); });
  await waitFor(() => expect(h.api.getPreference).toHaveBeenCalled());
  expect(screen.queryByText(/账号未设邮箱/)).toBeNull();
});

test('④ 提醒成效表：低阅读率标风险文字档，连续低阅读率给出「建议合并或停发」', async () => {
  mockApi({
    effectiveness: vi.fn(() => Promise.resolve({
      code: 0,
      data: {
        days: 30, threshold_pct: 15, weeks: 4,
        rows: [
          { type: 'work_reminder', label: '工作日报', sent: 198, events: 198, read: 13, read_rate: 6.6, feedback: { useful: 0, false_alarm: 0, snooze: 0 }, feedback_total: 0, weekly: [{ from: '2026-09-19', read: 3, sent: 50, read_rate: 6 }, { from: '2026-09-26', read: 3, sent: 50, read_rate: 6 }, { from: '2026-10-03', read: 3, sent: 50, read_rate: 6 }, { from: '2026-10-10', read: 4, sent: 48, read_rate: 8.3 }], suggest: 'merge_or_stop' },
          { type: 'cps_alert', label: 'CPS 预警', sent: 31, events: 40, read: 23, read_rate: 74.2, feedback: { useful: 2, false_alarm: 1, snooze: 0 }, feedback_total: 3, weekly: [], suggest: null },
        ],
        suggestions: [{ type: 'work_reminder' }],
      },
    })),
  });
  render(<NotificationEffectiveness />);
  await waitFor(() => expect(screen.getByTestId('noteff-work_reminder')).toBeTruthy());
  const low = screen.getByTestId('noteff-work_reminder');
  expect(low.textContent).toMatch(/建议合并或停发/);
  expect(low.querySelector('.dl-pct-warn')).toBeTruthy();
  const ok = screen.getByTestId('noteff-cps_alert');
  expect(ok.textContent).toMatch(/2\/1\/0/);
  expect(ok.textContent).not.toMatch(/建议/);
  expect(ok.querySelector('.dl-pct-warn')).toBeNull();
  expect(h.api.effectiveness).toHaveBeenCalledWith(30);
});

function pending() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('旧筛选迟到不能覆盖归档读取错误，重试当前筛选后才能显示空态', async () => {
  const first = pending();
  h.api.list.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error()).mockResolvedValueOnce({ code: 0, data: { items: [] } });
  render(<NotificationCenter />);
  fireEvent.click(screen.getByLabelText('关注中心'));
  fireEvent.click(screen.getByText('已归档'));
  await screen.findByRole('alert');
  await act(async () => first.resolve({ code: 0, data: { items: ITEMS } }));
  expect(screen.queryByText('客诉红线越线')).toBeNull();
  expect(screen.queryByText('没有已归档的通知')).toBeNull();
  fireEvent.click(screen.getByText('重试'));
  await screen.findByText('没有已归档的通知');
  expect(h.api.list).toHaveBeenLastCalledWith({ archived_only: 1, limit: 50 });
});

test('未读列表的已读写入失败保留行，单条及全部已读成功移除对应行', async () => {
  await openCenter();
  h.api.list.mockResolvedValueOnce({ code: 0, data: { items: ITEMS.slice(0, 2) } });
  await act(async () => fireEvent.click(screen.getByText('未读')));
  h.api.markRead.mockResolvedValueOnce({ code: 1, message: '标记失败' });
  await act(async () => fireEvent.click(screen.getByLabelText('未读：客诉红线越线')));
  expect(screen.getByLabelText('未读：客诉红线越线')).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByLabelText('未读：客诉红线越线')));
  expect(screen.queryByText('客诉红线越线')).toBeNull();
  await act(async () => fireEvent.click(screen.getByLabelText('全部标为已读')));
  expect(screen.getByText('没有未读通知')).toBeTruthy();
});

test('偏好读取失败锁定保存，关闭前发出的旧读取不覆盖重试结果', async () => {
  await openCenter();
  const old = pending();
  h.api.getPreference.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ code: 1 });
  fireEvent.click(screen.getByLabelText('通知偏好'));
  expect(screen.getByText('保存').disabled).toBe(true);
  fireEvent.click(screen.getByText('关闭偏好'));
  fireEvent.click(screen.getByLabelText('通知偏好'));
  await screen.findByRole('alert');
  expect(screen.getByText('保存').disabled).toBe(true);
  fireEvent.click(screen.getByText('保存'));
  expect(h.api.updatePreference).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('重试'));
  await screen.findByText(/账号未设邮箱/);
  expect(screen.getByText('保存').disabled).toBe(false);
  await act(async () => old.resolve({ code: 0, data: { effective_email: 'old@example.test' } }));
  expect(screen.getByText(/账号未设邮箱/)).toBeTruthy();
});

test('⑤ 按类型分流筛选与「本类已读」，未识别类型归入「其他」不丢失', async () => {
  const withCustom = [
    ...ITEMS,
    { id: 4, type: 'future_custom_type', level: 'info', title: '扩展类型通知', body: '', reason: null, critical: false, digest_count: 1, created_at: new Date().toISOString(), read_at: null, archived_at: null, snoozed_until: null },
  ];
  mockApi({
    unreadCount: vi.fn(() => Promise.resolve({ code: 0, data: { count: 3 } })),
    list: vi.fn(() => Promise.resolve({ code: 0, data: { items: withCustom } })),
  });
  await openCenter();
  // 未识别类型归入「其他」可见，且在「全部分类」里可见
  expect(screen.getByText('扩展类型通知')).toBeTruthy();
  const bar = screen.getByRole('group', { name: '按类型筛选' });
  const pill = (prefix) => [...bar.querySelectorAll('button')].find((b) => b.textContent.startsWith(prefix));
  expect(pill('其他')).toBeTruthy();
  expect(pill('CPS').textContent).toContain('1');

  // 切到「其他」只看扩展类型，且不显示「本类已读」（避免向后端提交非法类型）
  await act(async () => fireEvent.click(pill('其他')));
  expect(screen.getByText('扩展类型通知')).toBeTruthy();
  expect(screen.queryByText('客诉红线越线')).toBeNull();
  expect(screen.queryByText('本类已读')).toBeNull();

  // 切到「CPS」后点击「本类已读」
  await act(async () => fireEvent.click(pill('CPS')));
  expect(screen.getByText('客诉红线越线')).toBeTruthy();
  expect(screen.queryByText('预测告警汇总')).toBeNull();
  await act(async () => fireEvent.click(screen.getByText('本类已读')));
  expect(h.api.readByType).toHaveBeenCalledWith('cps_alert');
  expect(h.api.unreadCount).toHaveBeenCalledTimes(2);
});
