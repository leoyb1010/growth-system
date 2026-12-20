import React from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
const state = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  requests: [],
  navigate: vi.fn(),
  user: { id: 1, role: 'admin' },
}));
vi.mock('../hooks/useAuth', () => ({
  api: { get: state.get, post: state.post },
  useAuth: () => ({ user: state.user }),
}));
vi.mock('react-router-dom', async (original) => ({
  ...(await original()),
  useNavigate: () => state.navigate,
}));
vi.mock('../permissions/ability', () => ({
  can: (_r, action) => action !== 'cps.read',
  canUser: () => true,
  getCanonicalRole: () => 'super_admin',
  homeRouteFor: () => '/',
  isCpsChannelViewer: () => false,
  isCpsChannelUser: () => false,
}));
vi.mock('../utils/constants', () => ({
  getProgressColor: () => '',
  tableLabelOf: () => '',
  notifyFetchError: vi.fn(),
}));
vi.mock('../services/aiService', () => ({
  fetchPersonalDigest: async () => ({
    code: 0,
    data: { enabled: false, items: [] },
  }),
}));
vi.mock('../hooks/useHealth', () => ({
  default: () => ({ pending: false, ok: true, ms: 1 }),
}));
vi.mock('../hooks/useMediaQuery', () => ({ default: () => false }));
vi.mock('../theme/tokens', () => ({ paceTokenName: () => 'up' }));
vi.mock('antd', () => {
  const Wrap = ({ children }) => <div>{children}</div>;
  return {
    Row: Wrap,
    Col: Wrap,
    Card: Wrap,
    Tag: Wrap,
    Progress: Wrap,
    Badge: Wrap,
    Tooltip: Wrap,
    Space: Wrap,
    Empty: Wrap,
    Input: ({ value, onChange, onBlur, ...p }) => (
      <input
        aria-label={p['aria-label']}
        value={value ?? ''}
        onChange={onChange}
        onBlur={onBlur}
      />
    ),
    Select: ({ value, options, onChange, disabled, ...p }) => (
      <select
        aria-label={p['aria-label']}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
      >
        {(options || []).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    ),
    Button: ({ children, onClick, disabled }) => (
      <button onClick={onClick} disabled={disabled}>
        {children}
      </button>
    ),
    Segmented: ({ options, value, onChange }) => (
      <div>
        {options.map((o) => (
          <button
            key={o.value}
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    ),
    message: { error: vi.fn(), success: vi.fn() },
  };
});
vi.mock('../components/ui/SurfaceModal', () => ({ default: () => null }));
vi.mock('../components/ui/PageHeader', () => ({
  default: ({ title, subtitle, extra }) => (
    <header>
      <h1>{title}</h1>
      <p>{subtitle}</p>
      {extra}
    </header>
  ),
}));
vi.mock('../components/ui/PanelModal', () => ({ default: () => null }));
vi.mock('../components/ui/LedgerIcon', () => ({ default: () => null }));
import DashboardPage from './DashboardPage';
import { invalidateSharedRequests } from '../utils/sharedRequest';
const dashboard = (actual) => ({
  has_period_data: true,
  kpi_cards: {
    total_gmv_actual: actual,
    total_gmv_target: actual * 2,
    total_profit_actual: actual / 10,
    total_profit_target: actual / 5,
    dept_cards: [],
  },
});
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const request = (mode, index = 0) =>
  state.requests.filter((r) => r.mode === mode)[index];
async function succeed(req, value) {
  expect(req).toBeTruthy();
  await act(async () => req.resolve({ code: 0, data: dashboard(value) }));
}
async function initial() {
  render(
    <MemoryRouter initialEntries={['/?year=2026&quarter=Q3']}>
      <DashboardPage />
    </MemoryRouter>,
  );
  await waitFor(() => expect(request('quarter')).toBeTruthy());
  await succeed(request('quarter'), 100);
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('100.0');
}
beforeEach(() => {
  invalidateSharedRequests(); // 默认期间 /dashboard 走共享缓存，用例之间清掉
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-20T04:00:00Z'));
  state.requests.length = 0;
  state.get.mockReset();
  state.post.mockReset();
  state.navigate.mockReset();
  state.get.mockImplementation((url) => {
    if (url === '/projects') return Promise.resolve({ code: 0, data: [] });
    const p = new URL(url, 'http://synthetic');
    if (p.pathname !== '/dashboard') throw new Error('Unexpected API: ' + url);
    // 默认期间（当前季度）首页与侧栏共享无参 /dashboard；非默认期间才带显式 mode/year/quarter
    const req = {
      ...deferred(),
      mode: p.searchParams.get('mode') || 'quarter',
      year: p.searchParams.get('year') || '2026',
      quarter: p.searchParams.get('quarter') || 'Q3',
    };
    state.requests.push(req);
    return req.promise;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
test('pending period switch retains successful data and period label atomically', async () => {
  await initial();
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('100.0');
  expect(
    screen.getByText(/正在加载2026年 全年累计，仍显示2026年 Q3 季度/),
  ).toBeTruthy();
  await waitFor(() => expect(request('year')).toBeTruthy());
  await succeed(request('year'), 500);
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('500.0');
});
test('failed switch retains successful scope and supports retry', async () => {
  await initial();
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  await waitFor(() => expect(request('year')).toBeTruthy());
  await act(async () => request('year').reject(new Error('合成失败')));
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('100.0');
  fireEvent.click(screen.getByRole('button', { name: '重试部门数据' }));
  await waitFor(() => expect(request('year', 1)).toBeTruthy());
  await succeed(request('year', 1), 600);
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('600.0');
});
test('rapid quarter-year-quarter ignores late previous replies', async () => {
  await initial();
  const quarterCallsBefore = state.requests.filter((r) => r.mode === 'quarter').length;
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  await waitFor(() => expect(request('year')).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: '季度' }));
  // 回到默认期间复用已成功的共享结果（15s 内不重复请求），不重新发 quarter 请求
  await waitFor(() => expect(screen.getByTestId('home-dept-gmv').textContent).toBe('100.0'));
  expect(state.requests.filter((r) => r.mode === 'quarter')).toHaveLength(quarterCallsBefore);
  await succeed(request('year'), 500);
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('100.0');
});
test('historical year is queried and opens same-period review', async () => {
  await initial();
  fireEvent.change(screen.getByLabelText('年份'), {
    target: { value: '2025' },
  });
  fireEvent.blur(screen.getByLabelText('年份'));
  await waitFor(() => expect(request('quarter', 1)).toBeTruthy());
  expect(request('quarter', 1).year).toBe('2025');
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('100.0');
  await succeed(request('quarter', 1), 222);
  fireEvent.click(screen.getByRole('button', { name: '整体业务复盘 →' }));
  expect(state.navigate).toHaveBeenCalledWith(
    '/forecast?mode=quarter&year=2025&quarter=Q3',
    expect.objectContaining({
      state: expect.objectContaining({
        homeFilters: { channels: [], products: [] },
      }),
    }),
  );
});
test('same-mode quarter changes cannot attach an older response to newer heading', async () => {
  await initial();
  fireEvent.change(screen.getByLabelText('季度'), { target: { value: 'Q1' } });
  await waitFor(() => expect(request('quarter', 1)).toBeTruthy());
  fireEvent.change(screen.getByLabelText('季度'), { target: { value: 'Q2' } });
  await waitFor(() => expect(request('quarter', 2)).toBeTruthy());
  await succeed(request('quarter', 2), 200);
  await succeed(request('quarter', 1), 999);
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('200.0');
  expect(document.querySelector('.mh-department .mh-section-title').textContent).toContain('2026年 Q2 季度');
});
test('partial invalid year never queries dashboard', async () => {
  await initial();
  const count = state.requests.length;
  fireEvent.change(screen.getByLabelText('年份'), { target: { value: '202' } });
  fireEvent.blur(screen.getByLabelText('年份'));
  expect(state.requests).toHaveLength(count);
  expect(screen.getByLabelText('年份').value).toBe('2026');
});
test('prediction link during pending switch uses the period actually displayed', async () => {
  await initial();
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  fireEvent.click(screen.getByRole('button', { name: '整体业务预测 →' }));
  expect(state.navigate).toHaveBeenCalledWith(
    '/forecast?mode=quarter&year=2026&quarter=Q3',
    expect.objectContaining({
      state: expect.objectContaining({
        homeFilters: { channels: [], products: [] },
      }),
    }),
  );
  expect(state.post).not.toHaveBeenCalled();
});
