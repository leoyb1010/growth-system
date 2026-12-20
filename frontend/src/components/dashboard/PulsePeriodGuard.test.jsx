import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useAuth', () => ({ api: { get }, useAuth: () => ({ user: { id: 1, role: 'admin' } }) }));
vi.mock('../../permissions/ability', () => ({
  can: (_, key) => key.startsWith('project.'), isCpsChannelUser: () => false, isCpsChannelViewer: () => false,
}));
vi.mock('../ui/TodayUpdateDrawer', () => ({ default: ({ item }) => <div>更新目标 {item.goal_period.quarter}</div> }));
vi.mock('../ui/ReportingPeriodPicker', () => ({
  default: ({ onChange }) => <button onClick={() => onChange({ quarter: 'Q4' })}>切回当季</button>,
}));
vi.mock('../ui/PageHeader', () => ({ default: ({ extra, help }) => <header data-testid={help}>{extra}</header> }));
vi.mock('../ui/SurfaceModal', () => ({
  default: ({ open, children }) => open ? <div role="dialog">{children}</div> : null,
}));
import ManagementDashboard from './ManagementDashboard';
import HomeOperatingPulse from './HomeOperatingPulse';

const item = {
  id: 'project:21', source_type: 'project', source_id: 21, title: '运营更新',
  management_mode: 'continuous', can_quick_update: true, action_label: '定位项目',
  goal_period: { year: 2026, quarter: 'Q4' }, action_url: '/projects?focus=21&year=2025&quarter=Q1',
};
const pulse = title => ({ code: 0, data: {
  overall_state: 'attention', sections: {}, freshness: {}, items: [{ ...item, title }],
} });
const rows = quarter => ({ code: 0, data: [{
  id: 21, management_mode: 'continuous', name: '运营项目', goal_period: { year: 2026, quarter },
  status: '进行中', year: 2025, quarter: 'Q1',
}] });
function Location() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}
beforeEach(() => {
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-13T04:00:00Z'));
  get.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

test('从历史季切回当季，旧快照仅用于展示，当季快照到达后才允许更新', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  get.mockImplementation(async (url, config) => {
    if (url === '/projects') return config.params.quarter === 'Q4' ? pending : rows('Q3');
    if (url.startsWith('/dashboard/proactive-pulse')) return pulse('运营更新');
    return { code: 0, data: { kpi_cards: { dept_cards: [] } } };
  });
  render(<MemoryRouter initialEntries={['/?year=2026&quarter=Q3']}><ManagementDashboard /></MemoryRouter>);
  await screen.findByText('运营项目');
  expect(screen.getByTestId('dashboard')).toBeTruthy();
  fireEvent.click(screen.getAllByText('切回当季')[0]);
  fireEvent.click(await screen.findByRole('button', { name: /经营脉冲/ }));
  const button = screen.getByRole('button', { name: /快速更新/ });
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(screen.queryByText(/更新目标/)).toBeNull();
  await act(async () => finish(rows('Q4')));
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  expect(await screen.findByText('更新目标 Q4')).toBeTruthy();
});

test('快照周期正确而实际目标仍为历史季，仅跳转当季详情', async () => {
  get.mockImplementation(async url => {
    if (url.startsWith('/dashboard/proactive-pulse')) return pulse('跨季');
    if (url !== '/projects') return { code: 0, data: { kpi_cards: { dept_cards: [] } } };
    const res = rows('Q4');
    res.data[0].cycle_goal = { year: 2026, quarter: 'Q3' };
    return res;
  });
  render(<MemoryRouter><ManagementDashboard /><Location /></MemoryRouter>);
  await screen.findByText('运营项目');
  fireEvent.click(await screen.findByRole('button', { name: /经营脉冲/ }));
  fireEvent.click(screen.getByText('快速更新'));
  expect(await screen.findByText('/projects?focus=21&year=2026&quarter=Q4')).toBeTruthy();
  expect(screen.queryByText(/更新目标/)).toBeNull();
});

test('上一轮脉冲迟到不回退，持续运营深链优先使用目标季度', async () => {
  let finish;
  const navigate = vi.fn();
  get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(pulse('新结果'));
  const { rerender } = render(<HomeOperatingPulse onNavigate={navigate} />);
  rerender(<HomeOperatingPulse refreshKey={1} onNavigate={navigate} />);
  fireEvent.click(await screen.findByRole('button', { name: /经营脉冲/ }));
  await act(async () => finish(pulse('过时结果')));
  expect(screen.getByText('新结果')).toBeTruthy();
  fireEvent.click(screen.getByText('定位项目'));
  expect(navigate).toHaveBeenCalledWith('/projects?focus=21&year=2026&quarter=Q4');
});
