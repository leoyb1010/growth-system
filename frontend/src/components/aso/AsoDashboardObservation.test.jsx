import React from 'react';
import dayjs from 'dayjs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
const state = vi.hoisted(() => ({ getDashboard: vi.fn(), mode: 'missing', calls: [] }));
vi.mock('../../services/asoService', () => ({ asoApi: { getDashboard: state.getDashboard, getProducts: async () => ({ code: 0, data: [] }), dailyInsight: () => { throw new Error('Real AI prohibited'); } }, asoBus: { on: () => () => {} } }));
vi.mock('../../utils/constants', () => ({ notifyFetchError: () => 'Synthetic request failed' }));
vi.mock('antd', () => {
  const Wrap = ({ children }) => <div>{children}</div>;
  const Select = Wrap; Select.Option = Wrap;
  const Empty = ({ description, children }) => <div>{description}{children}</div>;
  return { Row: Wrap, Col: Wrap, Card: Wrap, Spin: Wrap, Select, Empty, Modal: Wrap, message: { error: vi.fn() },
    Button: ({ children, onClick }) => <button onClick={onClick}>{children}</button>,
    DatePicker: ({ value, onChange }) => <input aria-label="日报日期" value={value.format('YYYY-MM-DD')} onChange={e => onChange(dayjs(e.target.value))} />,
  };
});
vi.mock('echarts-for-react/lib/core', () => ({ default: () => null }));
vi.mock('echarts/core', () => ({ use: vi.fn() }));
vi.mock('echarts/charts', () => ({ LineChart: {}, BarChart: {} }));
vi.mock('echarts/components', () => ({ GridComponent: {}, TooltipComponent: {}, LegendComponent: {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));
vi.mock('../ui/MetricBand', () => ({ default: ({ items }) => <output data-testid="metrics">{JSON.stringify(items.map(({ key, value }) => ({ key, value })))}</output> }));
vi.mock('../ui/SurfaceModal', () => ({ default: () => null }));
vi.mock('../ui/RankBuckets', () => ({ default: () => null }));
vi.mock('../ui/LedgerIcon', () => ({ default: () => null }));
import AsoDashboardTab from './AsoDashboardTab';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-09-20T04:00:00Z'));
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Real network prohibited'); }));
  state.mode = 'missing'; state.calls.length = 0; state.getDashboard.mockReset();
  state.getDashboard.mockImplementation(async params => {
    state.calls.push(params);
    if (params.date) {
      const observed = state.mode !== 'missing' || params.date === '2026-09-19';
      return { code: 0, data: { selected_date: params.date, current: { has_data: true, has_keyword_data: observed, optimized_keywords: observed ? 1 : 0, total_volume: 0, total_cost: 0, t1_keywords: 0, t3_keywords: 0 }, delta: {} } };
    }
    return { code: 0, data: { end_date: params.end_date, trend: [{ date: '2026-09-19', has_keyword_data: true, optimized_keywords: 1, t3_keywords: 0, total_volume: 0 }], keyword_changes: state.mode === 'unknown-rank' ? { has_data: false, reason: '关键词排名观测不足，暂不判断到榜或掉榜', lost_t3: ['Synthetic invalid lost word'] } : { has_data: true, new_t1: [], new_t3: [], lost_t3: [] } } };
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
test('baseline-only today falls back once to the most recent observed zero-volume report, not only positive ranks/volume', async () => {
  render(<AsoDashboardTab />);
  await waitFor(() => expect(screen.getByLabelText('日报日期').value).toBe('2026-09-19'));
  expect(screen.getByText(/尚无日报，已切到最近有数据的 09-19/)).toBeTruthy();
  await waitFor(() => expect(screen.getByTestId('metrics').textContent).toContain('"key":"vol","value":0'));
  expect(screen.queryByText(/掉出 T3/)).toBeNull();
});
test('manual empty-date choice stays selected and is explicit about missing reports instead of showing zero cards', async () => {
  render(<AsoDashboardTab />);
  await waitFor(() => expect(screen.getByLabelText('日报日期').value).toBe('2026-09-19'));
  fireEvent.change(screen.getByLabelText('日报日期'), { target: { value: '2026-09-20' } });
  await waitFor(() => expect(screen.getByText(/2026-09-20 暂无日报数据/)).toBeTruthy());
  expect(screen.getByLabelText('日报日期').value).toBe('2026-09-20');
  expect(screen.queryByTestId('metrics')).toBeNull();
});
test('explicit zero-valued observed current day does not auto-jump', async () => {
  state.mode = 'observed'; render(<AsoDashboardTab />);
  await waitFor(() => expect(screen.getByTestId('metrics')).toBeTruthy());
  expect(screen.getByLabelText('日报日期').value).toBe('2026-09-20');
  expect(state.calls.some(call => call.date === '2026-09-19')).toBe(false);
});
test('unknown keyword observations show a neutral explanation even if a stale payload contains lost words', async () => {
  state.mode = 'unknown-rank'; render(<AsoDashboardTab />);
  await waitFor(() => expect(screen.getByText('关键词排名观测不足，暂不判断到榜或掉榜').getAttribute('role')).toBe('status'));
  expect(screen.queryByText(/掉出 T3/)).toBeNull();
  expect(screen.queryByText('Synthetic invalid lost word')).toBeNull();
});
