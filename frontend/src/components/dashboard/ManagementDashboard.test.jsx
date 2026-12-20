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
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
const state = vi.hoisted(() => ({
  get: vi.fn(),
  cps: vi.fn(),
  user: { id: 1, role: 'admin' },
  canCps: true,
  canProjects: true,
}));
vi.mock('../../hooks/useAuth', () => ({
  api: { get: state.get },
  useAuth: () => ({ user: state.user }),
}));
vi.mock('../../permissions/ability', () => ({
  can: (_r, action) =>
    action === 'cps.read'
      ? state.canCps
      : action === 'project.read'
        ? state.canProjects
        : true,
  isCpsChannelViewer: () => false,
  isCpsChannelUser: () => false,
}));
vi.mock('../../services/cpsService', () => ({
  cpsApi: {
    getDashboard: state.cps,
    getChannels: async () => ({
      code: 0,
      data: [
        { id: 1, name: '渠道甲' },
        { id: 2, name: '渠道乙' },
      ],
    }),
    getProducts: async () => ({ code: 0, data: [{ id: 3, name: '产品甲' }] }),
  },
}));
vi.mock('antd', () => ({
  Button: ({ children, onClick, disabled, ...props }) => (
    <button onClick={onClick} disabled={disabled} id={props.id}>
      {children}
    </button>
  ),
  Input: ({ onPressEnter, ...props }) => <input {...props} />,
  Select: ({ value, onChange, options = [], mode, ...props }) => (
    <select
      aria-label={props['aria-label']}
      multiple={mode === 'multiple'}
      value={value}
      onChange={(e) =>
        onChange(
          mode === 'multiple'
            ? [...e.target.selectedOptions].map((o) => Number(o.value))
            : e.target.value,
        )
      }
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));
vi.mock('../ui/SurfaceModal', () => ({
  default: ({ open, title, children, onCancel, onOk }) =>
    open ? (
      <div role="dialog">
        <h2>{title}</h2>
        {children}
        <button onClick={onCancel}>取消</button>
        <button onClick={onOk}>应用</button>
      </div>
    ) : null,
}));
vi.mock('../ui/PageHeader', () => ({
  default: ({ title, subtitle, extra }) => (
    <header>
      <h1>{title}</h1>
      <p>{subtitle}</p>
      {extra}
    </header>
  ),
}));
vi.mock('../ui/ReportingPeriodPicker', () => ({
  default: ({ onChange }) => (
    <button onClick={() => onChange({ mode: 'year' })}>全年累计</button>
  ),
}));
import ManagementDashboard from './ManagementDashboard';
import ForecastPeriodBoundary from './ForecastPeriodBoundary';
import { invalidateSharedRequests } from '../../utils/sharedRequest';
const dept = (gmv) => ({
  has_period_data: true,
  kpi_cards: {
    total_gmv_actual: gmv,
    total_gmv_target: 200,
    total_profit_actual: 20,
    total_profit_target: 40,
    dept_cards: [],
  },
});
const cpsData = {
  period: {
    recorded_rows: 1,
    new_sign: 3,
    renewal: 4,
    new_sign_amount: 12000,
    renewal_amount: 23000,
    actual_count: 6,
    actual_amount: 30000,
  },
  daily: {
    recorded_rows: 1,
    new_sign: 3,
    renewal: 4,
    new_sign_amount: 12000,
    renewal_amount: 23000,
    after_sale_refund: 1,
  },
  fixed_ranges: { daily: { date: '2026-11-12' } },
  trend: [
    { date: '2026-11-12', amount: 30000, count: 6, new_sign: 3, renewal: 4 },
  ],
};
const Location = () => (
  <output data-testid="location">
    {useLocation().pathname + useLocation().search}
  </output>
);
const mount = () =>
  render(
    <MemoryRouter initialEntries={['/?year=2026&quarter=Q4']}>
      <ManagementDashboard />
      <Location />
    </MemoryRouter>,
  );
beforeEach(() => {
  invalidateSharedRequests(); // 默认期间 /dashboard 走 15s 共享缓存，用例之间清掉
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-13T04:00:00Z'));
  state.canCps = true;
  state.canProjects = true;
  localStorage.clear();
  state.get.mockReset();
  state.cps.mockReset();
  state.get.mockImplementation((url) =>
    Promise.resolve({
      code: 0,
      data: url.startsWith('/dashboard')
        ? dept(100)
        : [
            {
              id: 1,
              name: '项目甲',
              management_mode: 'delivery',
              progress_pct: 50,
              status: '进行中',
            },
          ],
    }),
  );
  state.cps.mockResolvedValue({ code: 0, data: cpsData });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
test('real signing/receipt amounts stay separate; local filters never change department request or figures', async () => {
  mount();
  await screen.findByText('100.0');
  expect(screen.getByTestId('home-cps-gmv').textContent).toBe('3.5');
  expect(screen.getByTestId('home-cps-revenue').textContent).toBe('3.0');
  expect(screen.getByTestId('home-cps-count').textContent).toBe('6');
  expect(screen.getByTestId('yesterday-新签单量').textContent).toBe('3笔');
  expect(screen.getByTestId('yesterday-续费金额').textContent).toBe('2.3万元');
  expect(screen.getByText(/售后退款 −1 笔/)).toBeTruthy();
  const band = screen.getByTestId('home-cps-count').closest('.mh-cps-grid');
  expect(band.contains(screen.getByTestId('home-cps-revenue'))).toBe(true);
  expect(band.contains(screen.getByTestId('yesterday-新签金额'))).toBe(true);
  expect(band.nextElementSibling).toBe(screen.getByTestId('home-cps-trend'));
  const before = state.get.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: /CPS 筛选/ }));
  expect(screen.getByRole('heading', { name: 'CPS 筛选' })).toBeTruthy();
  expect(screen.getByRole('dialog').querySelector('.mh-filter-period')).toBeNull();
  fireEvent.change(screen.getByLabelText('渠道'), { target: { value: '1' } });
  fireEvent.click(screen.getByRole('button', { name: '应用' }));
  await waitFor(() =>
    expect(state.cps).toHaveBeenLastCalledWith(
      expect.objectContaining({ channel_ids: '1' }),
    ),
  );
  expect(state.get.mock.calls.length).toBe(before);
  expect(screen.getByTestId('location').textContent).toBe('/?year=2026&quarter=Q4&channel_ids=1');
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('100.0');
});
test('默认期间首页与侧栏共享一次 /dashboard 请求；切换非默认期间仍单独按期间取数', async () => {
  const first = mount();
  const second = mount();
  await screen.findAllByText('100.0');
  const dashboardCalls = () =>
    state.get.mock.calls.filter(
      ([url]) => url === '/dashboard' || url.startsWith('/dashboard?'),
    );
  expect(dashboardCalls()).toEqual([['/dashboard']]);
  first.unmount();
  second.unmount();
  cleanup();

  invalidateSharedRequests();
  state.get.mockClear();
  render(
    <MemoryRouter initialEntries={['/?year=2025&quarter=Q4']}>
      <ManagementDashboard />
    </MemoryRouter>,
  );
  await screen.findAllByText('100.0');
  expect(dashboardCalls()).toEqual([
    ['/dashboard?mode=quarter&year=2025&quarter=Q4'],
  ]);
});
test('no CPS permission means no CPS request, no heatmap or CPS prediction entry', async () => {
  state.canCps = false;
  mount();
  await screen.findByText('100.0');
  expect(state.cps).not.toHaveBeenCalled();
  expect(screen.queryByText('日实收热力图')).toBeNull();
  expect(screen.queryByRole('button', { name: /CPS 分析预测/ })).toBeNull();
});
test('a pending/failed new period retains old successful period labels and values, with retry', async () => {
  let reject;
  mount();
  await screen.findByText('100.0');
  state.get.mockImplementation((url) =>
    url.startsWith('/dashboard')
      ? new Promise((_r, no) => {
          reject = no;
        })
      : Promise.resolve({ code: 0, data: [] }),
  );
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  await waitFor(() => expect(reject).toBeTypeOf('function'));
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('100.0');
  expect(
    screen.getByText(/正在加载2026年 全年累计.*仍显示2026年 Q4 季度/),
  ).toBeTruthy();
  await act(async () => reject(new Error('合成失败')));
  expect(screen.getByRole('button', { name: '重试部门数据' })).toBeTruthy();
  expect(screen.getByTestId('home-dept-gmv').textContent).toBe('100.0');
});
test('all period projects ignore the retired local preference without deleting it', async () => {
  const oldKey = 'leobms:home-focus:v1:1:quarter:2026:Q4';
  localStorage.setItem(oldKey, '[1]');
  state.get.mockImplementation((url) =>
    Promise.resolve({
      code: 0,
      data: url.startsWith('/dashboard')
        ? dept(100)
        : Array.from({ length: 8 }, (_, i) => ({
            id: i + 1,
            name: '完整项目' + (i + 1),
            management_mode: i % 2 ? 'continuous' : 'delivery',
            progress_pct: 25,
            status: '进行中',
          })),
    }),
  );
  mount();
  await screen.findByText('完整项目8');
  expect(
    document.querySelectorAll('#home-project-list .mh-project-row'),
  ).toHaveLength(8);
  expect(screen.queryByRole('button', { name: '调整重点项目' })).toBeNull();
  expect(localStorage.getItem(oldKey)).toBe('[1]');
});
test('project permissions prevent a project request and do not turn denial into an empty count', async () => {
  state.canProjects = false;
  mount();
  await screen.findByText('100.0');
  expect(screen.getByText('当前账号暂无项目查看权限')).toBeTruthy();
  expect(state.get.mock.calls.some(([url]) => url === '/projects')).toBe(false);
});
test('a successful period change replaces the full project list while CPS dimensions leave it untouched', async () => {
  state.get.mockImplementation((url, config) =>
    Promise.resolve({
      code: 0,
      data: url.startsWith('/dashboard')
        ? dept(100)
        : [
            {
              id: config.params.quarter ? 1 : 2,
              name: config.params.quarter ? '季度项目' : '年度项目',
              management_mode: 'delivery',
              progress_pct: 50,
            },
          ],
    }),
  );
  mount();
  await screen.findByText('季度项目');
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  await screen.findByText('年度项目');
  expect(screen.queryByText('季度项目')).toBeNull();
  expect(screen.getByText('展示 1 项 · 共 1 项')).toBeTruthy();
});

test('future quarter never sends an inverted CPS range, shows future outlines and never fabricates zeros', async () => {
  render(
    <MemoryRouter initialEntries={['/?year=2027&quarter=Q1']}>
      <ManagementDashboard />
    </MemoryRouter>,
  );
  await screen.findByText('所选期间尚未开始。');
  expect(state.cps).not.toHaveBeenCalled();
  expect(document.querySelectorAll('.mh-day.future')).toHaveLength(90);
  expect(screen.getByTestId('home-cps-count').textContent).toBe('—');
});
test('yesterday date and heat boundary follow the server anchor instead of the browser fallback', async () => {
  state.cps.mockResolvedValue({
    code: 0,
    data: { ...cpsData, fixed_ranges: { daily: { date: '2026-11-10' } } },
  });
  mount();
  await screen.findByText('100.0');
  expect(document.querySelector('.mh-yesterday-head').textContent).toContain(
    '2026-11-10',
  );
  expect(
    document
      .querySelector('[data-date="2026-11-11"]')
      .classList.contains('future'),
  ).toBe(true);
});

test('overall forecast return preserves homepage CPS filters while keeping them out of the overall model URL', async () => {
  render(
    <MemoryRouter
      initialEntries={['/?year=2026&quarter=Q4&channel_ids=1&product_ids=3']}
    >
      <Routes>
        <Route path="/" element={<ManagementDashboard />} />
        <Route
          path="/forecast"
          element={
            <ForecastPeriodBoundary kind="business">
              <div>现有整体预测</div>
            </ForecastPeriodBoundary>
          }
        />
      </Routes>
      <Location />
    </MemoryRouter>,
  );
  await screen.findByText('100.0');
  fireEvent.click(screen.getByRole('button', { name: '整体业务预测 →' }));
  expect(screen.getByTestId('location').textContent).toBe(
    '/forecast?mode=quarter&year=2026&quarter=Q4',
  );
  fireEvent.click(screen.getByRole('button', { name: '← 返回经营主控台' }));
  await screen.findByText('100.0');
  expect(screen.getByTestId('location').textContent).toContain('channel_ids=1');
  expect(screen.getByTestId('location').textContent).toContain('product_ids=3');
});

test('failed period switch opens displayed-period prediction but returns to the complete homepage selection', async () => {
  render(
    <MemoryRouter
      initialEntries={['/?year=2026&quarter=Q4&channel_ids=1&product_ids=3']}
    >
      <Routes>
        <Route path="/" element={<ManagementDashboard />} />
        <Route
          path="/forecast"
          element={
            <ForecastPeriodBoundary kind="business">
              <div>现有整体预测</div>
            </ForecastPeriodBoundary>
          }
        />
      </Routes>
      <Location />
    </MemoryRouter>,
  );
  await screen.findByText('100.0');
  state.get.mockImplementation((url) =>
    url.startsWith('/dashboard') && url.includes('mode=year')
      ? Promise.reject(new Error('年度读取失败'))
      : Promise.resolve({
          code: 0,
          data: url.startsWith('/dashboard') ? dept(100) : [],
        }),
  );
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  await screen.findByRole('button', { name: '重试部门数据' });
  fireEvent.click(screen.getByRole('button', { name: '整体业务预测 →' }));
  expect(screen.getByTestId('location').textContent).toBe(
    '/forecast?mode=quarter&year=2026&quarter=Q4',
  );
  fireEvent.click(screen.getByRole('button', { name: '← 返回经营主控台' }));
  expect(screen.getByTestId('location').textContent).toContain('mode=year');
  expect(screen.getByTestId('location').textContent).toContain('channel_ids=1');
  expect(screen.getByTestId('location').textContent).toContain('product_ids=3');
});

test('on Shanghai quarter-start the homepage defaults to the new quarter without calling an inverted CPS range', async () => {
  vi.setSystemTime(new Date('2026-03-31T16:30:00Z'));
  render(
    <MemoryRouter initialEntries={['/']}>
      <ManagementDashboard />
    </MemoryRouter>,
  );
  await screen.findByText('100.0');
  // 默认期间走与侧栏共享的 /dashboard（后端 TZ 固定 Asia/Shanghai，默认期间即上海新季度 Q2），
  // 不再带显式期间参数；CPS 仍按前端上海业务日判定为未来季度，不发请求。
  expect(state.get).toHaveBeenCalledWith('/dashboard');
  expect(
    state.get.mock.calls.some(
      ([url]) => url.startsWith('/dashboard?') && url.includes('quarter=Q1'),
    ),
  ).toBe(false);
  expect(state.cps).not.toHaveBeenCalled();
  expect(screen.getByText('所选期间截至昨日尚无可汇总日期。')).toBeTruthy();
  expect(screen.getByTestId('home-cps-gmv').textContent).toBe('—');
});

test('趋势图与热力图双向选择同一自然日，未录入日不补零', async () => {
  state.cps.mockResolvedValue({ code: 0, data: {
    ...cpsData, trend: [{ ...cpsData.trend[0], new_sign_amount: 12000, renewal_amount: 23000 }],
  } });
  mount();
  const chart = await screen.findByRole('img', { name: /每日签约GMV趋势/ });
  fireEvent.click(document.querySelector('[data-date="2026-11-09"]'));
  const readout = screen.getByTestId('home-cps-trend-readout');
  expect(readout.textContent).toContain('2026-11-09 · 未录入（不按0计）');
  fireEvent.keyDown(chart, { key: 'ArrowRight' });
  fireEvent.keyDown(chart, { key: 'Enter' });
  expect(document.querySelector('.mh-day.is-selected').dataset.date).toBe('2026-11-10');
  expect(document.getElementById('home-day-detail').textContent).toContain('2026-11-10');
  fireEvent.keyDown(chart, { key: 'Escape' });
  expect(document.querySelector('.mh-day.is-selected')).toBeNull();
  expect(readout.textContent).toContain('签约GMV 3.5 万元');
});
