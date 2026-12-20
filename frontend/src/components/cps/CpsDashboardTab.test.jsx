import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import CpsDashboardTab from './CpsDashboardTab';

vi.mock('echarts-for-react/lib/core', () => ({ default: () => null }));
vi.mock('../../services/cpsService', () => {
  const result = data => async () => ({ code: 0, data });
  const channel = { channel_id: 27, channel_name: '示例投放', amount: 210000 };
  return { cpsBus: { on: () => () => {} }, cpsApi: {
    getChannels: result([{ id: 27, name: channel.channel_name }]), getProducts: result([]),
    getAlerts: result([{ ...channel, id: 4, title: '示例投放异常', rule_name: '波动提醒' }]),
    getDashboard: result({ top_channels: [channel] }), periodAnalysis: result({ headline: '示例投放的分析' }),
  } };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
test('渠道名称默认隐藏，切页或离开后重新隐藏，保留当前筛选', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  const page = active => <MemoryRouter initialEntries={['/cps?channel_ids=27']}><CpsDashboardTab active={active} /></MemoryRouter>;
  const { rerender } = render(page(true));
  await screen.findAllByTitle('渠道 #27');
  const hidden = () => {
    expect(document.body.innerHTML).not.toContain('示例投放');
    expect(screen.getByRole('status').textContent).toContain('渠道 #27');
  };
  hidden();
  fireEvent.click(screen.getAllByText('显示渠道名')[1]);
  expect(document.querySelector('.rank-name').title).toBe('示例投放');
  fireEvent.click(screen.getAllByText('隐藏渠道名')[0]);
  hidden();
  fireEvent.click(screen.getAllByText('显示渠道名')[0]);
  rerender(page(false));
  rerender(page(true));
  hidden();
  fireEvent.click(screen.getAllByText('显示渠道名')[0]);
  fireEvent(window, new Event('pagehide'));
  hidden();
});
