import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import ForecastPage from './ForecastPage';

const post = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useAuth', () => ({
  api: { post, get: async () => ({ code: 0, data: [] }) }, useAuth: () => ({ user: { role: 'admin' } }),
}));
vi.mock('../components/dashboard/ForecastPeriodBoundary', () => ({ default: ({ children }) => children }));
vi.mock('../components/ForecastAlertPanel', () => ({ default: () => null }));
vi.mock('../components/ForecastInsightPanel', () => ({
  PathToTargetPanel: () => null, ModelBadges: () => null,
  AiDiagnosisCard: ({ factors }) => <output data-testid="diagnosis">{factors.global_growth ?? '自动'}</output>,
}));
vi.mock('../components/ui/PageHeader', () => ({ default: () => null }));
vi.mock('../components/ui/FactorHelp', () => ({ default: () => null }));
vi.mock('../utils/constants', () => ({ notifyFetchError: () => '重新计算失败' }));
vi.mock('antd', () => {
  const Wrap = ({ children }) => <div>{children}</div>;
  return {
    Button: ({ onClick, children }) => <button onClick={onClick}>{children}</button>,
    Card: Wrap, Row: Wrap, Col: Wrap, Segmented: Wrap, Spin: Wrap, Tag: Wrap, Tooltip: Wrap, Collapse: Wrap,
    Slider: ({ value, onChange, max }) => max === 100 && <input aria-label="环比" value={value} onChange={e => onChange(Number(e.target.value))} />,
  };
});

const result = as_of => ({ code: 0, data: { as_of, indicators: [] } });
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(350); });
const change = value => fireEvent.change(screen.getByLabelText('环比'), { target: { value } });
afterEach(() => { cleanup(); vi.useRealTimers(); });

test('防抖中旧响应无效，重算失败保留上次参数及 AI 诊断，重试恢复最新结果', async () => {
  vi.useFakeTimers();
  let resolve;
  post.mockResolvedValueOnce(result('初始'))
    .mockImplementationOnce(() => new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce({ code: 1 })
    .mockResolvedValueOnce(result('重算'));
  render(<ForecastPage />);
  await tick();
  fireEvent.click(screen.getByText('调整因素'));
  change('10'); await tick();
  change('20');
  await act(async () => resolve(result('过时')));
  expect(screen.queryByText(/锚点 过时/)).toBeNull();
  expect(screen.getByText(/正在重新计算/)).toBeTruthy();
  await tick();
  expect(screen.getByRole('alert').textContent).toContain('历史环比');
  expect(screen.getByText(/锚点 初始/)).toBeTruthy();
  expect(screen.getByTestId('diagnosis').textContent).toBe('自动');
  await act(async () => fireEvent.click(screen.getByText('重试')));
  expect(screen.getByText(/锚点 重算/)).toBeTruthy();
  expect(screen.getByTestId('diagnosis').textContent).toBe('20');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(post).toHaveBeenCalledTimes(4);
});
