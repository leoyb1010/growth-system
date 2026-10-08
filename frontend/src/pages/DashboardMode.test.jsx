import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

const state = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), notify: vi.fn(), requests: [], user: { id: 1, name: '合成审计用户', role: 'admin' } }));
vi.mock('../hooks/useAuth', () => ({ api: { get: state.get, post: state.post }, useAuth: () => ({ user: state.user }) }));
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal(), useNavigate: () => vi.fn() }));
vi.mock('../permissions/ability', () => ({ can: () => true, canUser: () => true, getCanonicalRole: () => 'super_admin', homeRouteFor: () => '/' }));
vi.mock('../utils/constants', () => ({ getProgressColor: () => '', tableLabelOf: () => '', notifyFetchError: state.notify }));
vi.mock('../services/aiService', () => ({ fetchPersonalDigest: async () => ({ code: 0, data: { enabled: false, items: [] } }) }));
vi.mock('../hooks/useHealth', () => ({ default: () => ({ pending: false, ok: true, ms: 1 }) }));
vi.mock('../hooks/useMediaQuery', () => ({ default: () => false }));
vi.mock('../theme/tokens', () => ({ paceTokenName: () => 'up' }));
vi.mock('antd', () => {
  const Wrap = ({ children }) => <div>{children}</div>;
  return {
    Row: Wrap, Col: Wrap, Card: Wrap, Tag: Wrap, Progress: Wrap, Badge: Wrap, Empty: Wrap, Tooltip: Wrap, Space: Wrap,
    Input: ({ value, onChange, onBlur }) => <input aria-label="年份" value={value ?? ''} onChange={onChange} onBlur={onBlur} />,
    Select: ({ value, options, onChange, disabled }) => <select aria-label="季度" value={value} onChange={e => onChange(e.target.value)} disabled={disabled}>{options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>,
    Button: ({ children, onClick, disabled }) => <button onClick={onClick} disabled={disabled}>{children}</button>,
    Segmented: ({ options, value, onChange }) => <div role="group" aria-label="统计口径">{options.map(option => <button key={option.value} aria-pressed={value === option.value} onClick={() => onChange(option.value)}>{option.label}</button>)}</div>,
    message: { error: vi.fn(), success: vi.fn() },
  };
});
vi.mock('../components/ui/PageHeader', () => ({ default: ({ title, subtitle, extra }) => <header><h1>{title}</h1><p data-testid="scope-heading">{subtitle}</p>{extra}</header> }));
vi.mock('../components/ui/HeroBand', () => ({ default: ({ gmv, profit }) => <output data-testid="hero">{JSON.stringify({ gmv, profit })}</output> }));
vi.mock('../components/ui/PanelModal', () => ({ default: () => null }));
vi.mock('../components/ui/PanelCard', () => ({ default: () => null }));
vi.mock('../components/ui/CockpitBand', () => ({ default: () => null }));
vi.mock('../components/ui/CockpitGallerySection', () => ({ default: () => null }));
vi.mock('../components/ui/MobileFold', () => ({ default: () => null }));
vi.mock('../components/ui/DueGantt', () => ({ default: () => null }));
vi.mock('../components/ui/DailyHeatmap', () => ({ default: () => null }));
vi.mock('../components/ui/PageSkeleton', () => ({ default: () => <div>正在加载主控台</div> }));
vi.mock('../components/ui/LedgerIcon', () => ({ default: () => null }));
vi.mock('../components/ui/motion/StatusButton', () => ({ default: () => null }));
import DashboardPage from './DashboardPage';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const dashboard = actual => ({ current_year: 2026, current_quarter: 'Q3', time_progress: 50, kpi_cards: { total_gmv_actual: actual, total_gmv_target: actual * 2, total_gmv_rate: 50, total_profit_actual: actual / 10, total_profit_target: actual / 5, total_profit_rate: 50 } });
const trend = actual => ({ gmv: [actual - 1, actual], profit: [1, 2] });
const hero = () => JSON.parse(screen.getByTestId('hero').textContent);
const request = (kind, mode, index = 0) => state.requests.filter(req => req.kind === kind && req.mode === mode)[index];
async function succeed(req, data) { expect(req).toBeTruthy(); await act(async () => { req.resolve({ code: 0, data }); }); }
async function fail(req) { expect(req).toBeTruthy(); await act(async () => { req.reject({ code: 500, message: '合成服务错误' }); }); }
async function initial() {
  render(<MemoryRouter initialEntries={['/?year=2026&quarter=Q3']}><DashboardPage /></MemoryRouter>);
  await succeed(request('dashboard', 'quarter'), dashboard(100));
  await succeed(request('trend', 'quarter'), trend(100));
  expect(hero().gmv.value).toBe(100);
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-20T04:00:00Z'));
  state.requests.length = 0;
  state.get.mockReset(); state.post.mockReset(); state.notify.mockReset();
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Real network prohibited in this test'); }));
  state.get.mockImplementation(url => {
    if (url === '/projects/stale') return Promise.resolve({ code: 0, data: [] });
    const parsed = new URL(url, 'http://synthetic');
    if (!['/dashboard', '/dashboard/trend'].includes(parsed.pathname)) throw new Error(`Unmocked API prohibited: ${url}`);
    const req = { ...deferred(), kind: parsed.pathname.endsWith('/trend') ? 'trend' : 'dashboard', mode: parsed.searchParams.get('mode'), year: parsed.searchParams.get('year'), quarter: parsed.searchParams.get('quarter') };
    state.requests.push(req); return req.promise;
  });
  state.post.mockImplementation(url => {
    if (url !== '/dashboard/forecast') throw new Error(`Unmocked POST prohibited: ${url}`);
    return Promise.resolve({ code: 0, data: { indicators: [{ name: 'GMV', horizons: [{ key: 'current_quarter', p25: 180, p50: 200, p75: 220 }, { key: 'full_year', p25: 900, p50: 1000, p75: 1100 }], achievement: { current_quarter: { target: 200 }, full_year: { target: 1000 } } }] } });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

test('slow mode switch retains an atomic successful data/label/forecast scope and explicit loading notice', async () => {
  await initial();
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  expect(screen.getByTestId('scope-heading').textContent).toContain('Q3 季度');
  expect(hero().gmv.value).toBe(100);
  expect(hero().gmv.hint).toContain('本季目标');
  expect(hero().gmv.forecast.scope).toBe('quarter');
  expect(screen.getByText(/正在加载.*全年累计.*仍显示.*Q3 季度/)).toBeTruthy();
  expect(screen.getByRole('button', { name: '季度' }).disabled).toBe(false);
  await succeed(request('dashboard', 'year'), dashboard(500));
  expect(screen.getByTestId('scope-heading').textContent).toContain('全年累计');
  expect(hero().gmv.value).toBe(500);
  expect(hero().gmv.hint).toContain('全年目标');
  expect(hero().gmv.forecast.scope).toBe('year');
  expect(hero().gmv.series).toBeUndefined();
});

test('failed switch keeps successful scope and supports retry without hiding existing actions', async () => {
  await initial();
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  await fail(request('dashboard', 'year'));
  expect(screen.getByTestId('scope-heading').textContent).toContain('Q3 季度');
  expect(hero().gmv.forecast.scope).toBe('quarter');
  expect(screen.getByText(/全年累计加载失败.*仍显示.*Q3 季度/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '重试加载' }));
  await succeed(request('dashboard', 'year', 1), dashboard(600));
  expect(hero().gmv.value).toBe(600);
  expect(screen.getByTestId('scope-heading').textContent).toContain('全年累计');
  expect(screen.queryByText(/全年累计加载失败/)).toBeNull();
});

test('fast new trend must not attach to old-scope metrics while the dashboard request is pending', async () => {
  await initial();
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  await succeed(request('trend', 'year'), trend(500));
  expect(hero().gmv.value).toBe(100);
  expect(hero().gmv.series).toBeUndefined();
  await succeed(request('dashboard', 'year'), dashboard(500));
  expect(hero().gmv.series).toEqual([499, 500]);
});

test('rapid quarter-year-quarter keeps latest dashboard and trend, ignoring older late replies', async () => {
  await initial();
  fireEvent.click(screen.getByRole('button', { name: '全年累计' }));
  fireEvent.click(screen.getByRole('button', { name: '季度' }));
  await succeed(request('dashboard', 'quarter', 1), dashboard(120));
  await succeed(request('trend', 'quarter', 1), trend(120));
  await succeed(request('dashboard', 'year'), dashboard(500));
  await succeed(request('trend', 'year'), trend(500));
  expect(hero().gmv.value).toBe(120);
  expect(hero().gmv.series).toEqual([119, 120]);
  expect(hero().gmv.forecast.scope).toBe('quarter');
  expect(screen.getByTestId('scope-heading').textContent).toContain('Q3 季度');
});

test('year selection is propagated, never relabels pending data, and hides the current forecast for history', async () => {
  await initial();
  fireEvent.change(screen.getByLabelText('年份'), { target: { value: '2025' } });
  fireEvent.blur(screen.getByLabelText('年份'));
  const next = request('dashboard', 'quarter', 1);
  expect(next.year).toBe('2025'); expect(next.quarter).toBe('Q3');
  expect(screen.getByTestId('scope-heading').textContent).toContain('2026年');
  await succeed(next, dashboard(222));
  expect(screen.getByTestId('scope-heading').textContent).toContain('2025年 Q3');
  expect(hero().gmv.value).toBe(222); expect(hero().gmv.forecast).toBeNull();
  expect(hero().gmv.forecastPending).toBe(false);
  expect(hero().gmv.hideDelta).toBe(true);
  expect(screen.getByText(/非当前期间不显示当前预测/)).toBeTruthy();
});

test('same-mode quarter changes do not accept a late response for a different quarter', async () => {
  await initial();
  fireEvent.change(screen.getByLabelText('季度'), { target: { value: 'Q1' } });
  fireEvent.change(screen.getByLabelText('季度'), { target: { value: 'Q2' } });
  const first = request('dashboard', 'quarter', 1), last = request('dashboard', 'quarter', 2);
  expect(first.quarter).toBe('Q1'); expect(last.quarter).toBe('Q2');
  await succeed(last, dashboard(200)); await succeed(first, dashboard(100));
  expect(hero().gmv.value).toBe(200);
  expect(screen.getByTestId('scope-heading').textContent).toContain('Q2');
  expect(hero().gmv.forecast).toBeNull();
});

test('partial/invalid year input never triggers a query', async () => {
  await initial(); const count = state.requests.length;
  fireEvent.change(screen.getByLabelText('年份'), { target: { value: '202' } });
  fireEvent.blur(screen.getByLabelText('年份'));
  expect(state.requests.length).toBe(count);
  expect(screen.getByLabelText('年份').value).toBe('2026');
});
