import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

const mockGet = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useAuth', () => ({ api: { get: mockGet } }));
import HomeOperatingPulse from './HomeOperatingPulse';

beforeEach(() => {
  vi.stubGlobal('matchMedia', (q) => ({
    matches: q.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {},
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  mockGet.mockReset();
});

test('renders proactive pulse chips, stale trust warning, system health, and quick update in a dialog', async () => {
  mockGet.mockResolvedValue({
    code: 0,
    data: {
      today: '2026-11-27',
      overall_state: 'attention',
      stale_warnings: ['CPS 数据滞后 2 天'],
      items: [
        {
          id: 'project:7',
          source_type: 'project',
          source_id: 7,
          priority: 'critical',
          title: '核心渠道攻坚',
          summary: '风险 · 4 天未更新',
          owner_name: '张三',
          can_quick_update: true,
          action_label: '更新进展',
          action_url: '/projects?focus=7',
        },
      ],
      sections: {
        projects: { status: 'ok', risk_count: 1, stale_count: 2 },
        forecast_alerts: { status: 'ok', open_count: 1 },
        cps_war_room: { status: 'ok', brief_date: '2026-11-25', headline: '渠道退款抬升', p0_count: 1, p1_count: 0 },
        weekly_insights: { status: 'empty', draft_count: 0 },
        personal_digest: { status: 'ok', summary: '今日优先处理核心渠道' },
      },
      freshness: {
        data_as_of: '2026-11-27T08:00:00Z',
        cps: { status: 'ok', latest_date: '2026-11-25', lag_days: 2, stale: true },
        aso: { status: 'forbidden' },
        system_health: {
          status: 'ok',
          scheduled_runs: { failed_7d: 0 },
          backup: { age_hours: 3.5 },
          llm_7d: { total: 10, fallback_count: 1 },
        },
      },
    },
  });

  const onQuick = vi.fn();
  const onAsk = vi.fn();
  render(<MemoryRouter><HomeOperatingPulse canUseAi onQuickUpdateProject={onQuick} onAskAi={onAsk} onNavigate={vi.fn()} /></MemoryRouter>);

  await screen.findByTestId('home-operating-pulse');
  const trigger = screen.getByRole('button', { name: /经营脉冲 · 1 项待看/ });
  expect(trigger.textContent).toContain('CPS 11-25');
  expect(trigger.textContent).toContain('数据待补录');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('核心渠道攻坚')).toBeNull();
  expect(screen.queryByText(/风险\/需关注 1/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '问 AI' }));
  expect(onAsk).toHaveBeenCalledWith(expect.stringContaining('今日经营脉冲'));
  expect(onAsk).toHaveBeenCalledWith(expect.stringContaining('渠道退款抬升'));
  fireEvent.click(trigger);
  expect(await screen.findByRole('dialog', { name: '今日经营脉冲' })).toBeTruthy();
  expect(screen.getByTestId('pulse-stale-warning').textContent).toContain('无预警不代表无异常');
  expect(screen.getByText(/风险\/需关注 1/)).toBeTruthy();
  expect(screen.getByText(/备份 3.5h 前/)).toBeTruthy();

  expect(screen.getByText('超3天未更 2')).toBeTruthy();
  expect(screen.getByText('预测告警 1')).toBeTruthy();
  expect(screen.getByText('CPS 作战室 1')).toBeTruthy();
  expect(screen.getByText('今日优先处理核心渠道')).toBeTruthy();
  expect(screen.queryByText(/ASO 数据/)).toBeNull();
  await screen.findByText('核心渠道攻坚');
  fireEvent.click(screen.getByRole('button', { name: '快速更新' }));
  expect(onQuick).toHaveBeenCalledWith(7);

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ }));
  expect(mockGet).toHaveBeenLastCalledWith('/dashboard/proactive-pulse?refresh=1');
});

test('never displays all-clear when data is stale', async () => {
  mockGet.mockResolvedValue({
    code: 0,
    data: {
      today: '2026-11-27',
      overall_state: 'stale',
      stale_warnings: ['CPS 数据滞后 3 天'],
      items: [],
      sections: {
        projects: { status: 'empty', risk_count: 0, stale_count: 0 },
        forecast_alerts: { status: 'empty', open_count: 0 },
        cps_war_room: { status: 'forbidden' },
        weekly_insights: { status: 'forbidden' },
        personal_digest: { status: 'empty' },
      },
      freshness: {
        cps: { status: 'ok', latest_date: '2026-11-24', lag_days: 3, stale: true },
        aso: { status: 'forbidden' },
        system_health: { status: 'forbidden' },
      },
    },
  });
  render(<MemoryRouter><HomeOperatingPulse /></MemoryRouter>);
  await screen.findByText(/数据待补录/);
  expect(screen.queryByText(/今日经营节奏平稳/)).toBeNull();
});
