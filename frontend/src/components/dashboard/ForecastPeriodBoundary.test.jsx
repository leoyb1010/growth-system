import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MemoryRouter, useLocation, useSearchParams } from 'react-router-dom';
const calls = vi.hoisted(() => ({ get: vi.fn(), cps: vi.fn() }));
vi.mock('../../hooks/useAuth', () => ({
  api: { get: calls.get },
  useAuth: () => ({ user: { id: 1 } }),
}));
vi.mock('../../services/cpsService', () => ({
  cpsApi: { getDashboard: calls.cps },
}));
vi.mock('antd', () => ({
  Button: ({ children, onClick }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));
vi.mock('../ui/ReportingPeriodPicker', () => ({ default: () => null }));
vi.mock('../ui/PageHeader', () => ({
  default: ({ title, subtitle, extra }) => (
    <header>
      <h1>{title}</h1>
      {subtitle}
      {extra}
    </header>
  ),
}));
import ForecastPeriodBoundary from './ForecastPeriodBoundary';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-13T04:00:00Z'));
  calls.get.mockReset();
  calls.cps.mockReset();
  calls.get.mockResolvedValue({
    code: 0,
    data: {
      has_period_data: true,
      kpi_cards: {
        total_gmv_actual: 100,
        total_gmv_target: 200,
        total_profit_actual: 10,
        total_profit_target: 20,
      },
    },
  });
  calls.cps.mockResolvedValue({
    code: 0,
    data: {
      period: {
        recorded_rows: 1,
        new_sign_amount: 10,
        renewal_amount: 20,
        actual_amount: 25,
      },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
test('historical overall view requests the chosen dashboard and never mounts live prediction', async () => {
  render(
    <MemoryRouter
      initialEntries={['/forecast?mode=quarter&year=2025&quarter=Q2']}
    >
      <ForecastPeriodBoundary kind="business">
        <div>Live model must not mount</div>
      </ForecastPeriodBoundary>
    </MemoryRouter>,
  );
  await screen.findByText('100.0');
  expect(screen.queryByText('Live model must not mount')).toBeNull();
  expect(calls.get).toHaveBeenCalledWith(
    '/dashboard?mode=quarter&year=2025&quarter=Q2',
  );
});
test('historical CPS view sends inherited channel/product scope to the real aggregation, not live model', async () => {
  render(
    <MemoryRouter
      initialEntries={[
        '/cps?tab=forecast&mode=year&year=2025&quarter=Q4&channel_ids=1,2&product_ids=3',
      ]}
    >
      <ForecastPeriodBoundary kind="cps">
        <div>Live model must not mount</div>
      </ForecastPeriodBoundary>
    </MemoryRouter>,
  );
  await screen.findByText(/所选历史期间只显示实际/);
  expect(calls.cps).toHaveBeenCalledWith(
    expect.objectContaining({
      start_date: '2025-01-01',
      end_date: '2025-12-31',
      channel_ids: '1,2',
      product_ids: '3',
    }),
  );
  expect(screen.queryByText('Live model must not mount')).toBeNull();
});
test('current context renders the existing live model while preserving selected period', () => {
  render(
    <MemoryRouter initialEntries={['/forecast?mode=year&year=2026&quarter=Q4']}>
      <ForecastPeriodBoundary kind="business">
        <div>Existing live model</div>
      </ForecastPeriodBoundary>
    </MemoryRouter>,
  );
  expect(screen.getByText('Existing live model')).toBeTruthy();
  expect(screen.getByText(/2026年 全年累计/)).toBeTruthy();
  expect(calls.get).not.toHaveBeenCalled();
});

test('quarter-start classification follows Shanghai for the same instant in a non-UTC+8 browser', () => {
  vi.setSystemTime(new Date('2026-03-31T16:30:00Z'));
  render(
    <MemoryRouter
      initialEntries={['/forecast?mode=quarter&year=2026&quarter=Q2']}
    >
      <ForecastPeriodBoundary kind="business">
        <div>上海已进入第二季度</div>
      </ForecastPeriodBoundary>
    </MemoryRouter>,
  );
  expect(screen.getByText('上海已进入第二季度')).toBeTruthy();
  expect(calls.get).not.toHaveBeenCalled();
});

test('CPS forecast edits override entry return context and return the latest dimensions', () => {
  const Edit = () => {
    const [params, setParams] = useSearchParams();
    return (
      <button
        onClick={() => {
          const next = new URLSearchParams(params);
          next.set('channel_ids', '9');
          next.set('product_ids', '8');
          setParams(next);
        }}
      >
        更改预测筛选
      </button>
    );
  };
  const Location = () => (
    <output data-testid="return-location">
      {useLocation().pathname + useLocation().search}
    </output>
  );
  render(
    <MemoryRouter
      initialEntries={[
        {
          pathname: '/cps',
          search:
            '?tab=forecast&mode=quarter&year=2026&quarter=Q4&channel_ids=1&product_ids=3',
          state: {
            homeContext: {
              period: { mode: 'quarter', year: 2026, quarter: 'Q4' },
              filters: { channels: [1], products: [3] },
            },
          },
        },
      ]}
    >
      <ForecastPeriodBoundary kind="cps">
        <Edit />
      </ForecastPeriodBoundary>
      <Location />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: '更改预测筛选' }));
  fireEvent.click(screen.getByRole('button', { name: '← 返回经营主控台' }));
  expect(screen.getByTestId('return-location').textContent).toContain(
    'channel_ids=9',
  );
  expect(screen.getByTestId('return-location').textContent).toContain(
    'product_ids=8',
  );
});
