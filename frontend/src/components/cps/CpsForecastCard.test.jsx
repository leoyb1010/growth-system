import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LIGHT, DARK } from '../../theme/tokens';

vi.mock('../../services/cpsService', () => ({ cpsApi: {} }));
vi.mock('../../utils/constants', () => ({ notifyFetchError: vi.fn() }));
vi.mock('../ui/SurfaceModal', () => ({ default: () => null }));
vi.mock('echarts-for-react/lib/core', () => ({ default: () => null }));
vi.mock('echarts/core', () => ({ use: vi.fn() }));
vi.mock('echarts/charts', () => ({ LineChart: {}, BarChart: {} }));
vi.mock('echarts/components', () => ({ GridComponent: {}, TooltipComponent: {}, LegendComponent: {}, MarkLineComponent: {}, MarkAreaComponent: {} }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }));

import { ForecastCard } from './CpsForecastTab';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network'); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('style'); });

const horizon = amount => ({
  label: '合成收入预测', confidence: 'medium', actual_to_date: 100, projected_days: 7,
  baseline: { p25: 150, p50: 200, p75: 250 }, scenario: { p50: 200 + amount },
  delta: { amount, pct: amount / 2 },
  breakdown: { renewal_floor: 100, newsign_scenario: 100 + amount, newsign_baseline: 100 },
});

test.each([['light', LIGHT], ['dark', DARK]])('scenario revenue movement uses the business direction in %s theme', (_, theme) => {
  document.documentElement.style.setProperty('--up', theme.up);
  document.documentElement.style.setProperty('--down', theme.down);
  const { rerender } = render(<ForecastCard h={horizon(20)} scenarioActive />);
  const expected = document.createElement('span');
  expected.style.color = theme.up;
  expect(screen.getByText(/▲.*20 元/).style.color).toBe(expected.style.color);
  rerender(<ForecastCard h={horizon(-20)} scenarioActive />);
  expected.style.color = theme.down;
  expect(screen.getByText(/▼.*20 元/).style.color).toBe(expected.style.color);
});

test('zero movement remains neutral and inactive scenarios do not display a delta', () => {
  const { rerender } = render(<ForecastCard h={horizon(0)} scenarioActive />);
  expect(screen.getByText(/^0 元（0\.0%）$/).style.color).toBe('var(--faint)');
  rerender(<ForecastCard h={horizon(20)} scenarioActive={false} />);
  expect(screen.queryByText(/▲.*20 元/)).toBeNull();
});
