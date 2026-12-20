import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import CpsResearchTab from './CpsResearchTab';

const get = vi.hoisted(() => vi.fn());
vi.mock('../../hooks/useAuth', () => ({ api: { get } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); get.mockReset(); });

test('研究台保留零回传提示，点击后查看生效倒计时、断供、缺失和通道红线', async () => {
  vi.stubGlobal('matchMedia', (q) => ({
    matches: q.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {},
  }));
  const data = {
    date: '2026-12-11', no_data: true,
    blank_fields: [{ metric: 'complaint_ledger', metric_label: '客诉', days: 5 }],
    stale_channels: [{ channel: '渠道乙', last_date: '2026-12-08', days: 3 }],
    upcoming_intel: [{ id: 1, title: '政策即将调整', days_left: 2, effective_date: '2026-12-14' }],
    redline: { rolling_days: 30, channels: [{ pay_channel_id: 1, pay_channel: '通道甲', status: 'over',
      redline_bp: 20, rolling_rate_bp: 25, redline_action: '复核支付' }] },
  };
  get.mockImplementation(async (url) => ({ code: 0, data: url.startsWith('/cps/sentinel?') ? data : {} }));
  render(<MemoryRouter initialEntries={['/cps?tab=research']}><CpsResearchTab /></MemoryRouter>);
  const trigger = await screen.findByRole('button', { name: /哨兵提示/ });
  expect(trigger.textContent).toContain('生效倒计时 1 项');
  expect(trigger.textContent).toContain('数据异常 2 项');
  expect(screen.getByText(/全渠道零回传/)).toBeTruthy();
  expect(screen.queryByText('政策即将调整')).toBeNull();
  expect(screen.queryByText(/复核支付/)).toBeNull();
  fireEvent.click(trigger);
  const modal = await screen.findByRole('dialog');
  for (const text of ['政策即将调整', '客诉近 5 天没有数据', '渠道乙 断供', '已触线', '25‱', '复核支付']) {
    expect(modal.textContent).toContain(text);
  }
});
