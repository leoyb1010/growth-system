import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

const get = vi.fn();
vi.mock('../../services/cpsWarRoomService', () => ({
  warRoomApi: {
    get: (...a) => get(...a),
    meta: () => Promise.resolve({ code: 0, data: { channels: [], products: [], pay_channels: [] } }),
    scenario: vi.fn(), updateInsight: vi.fn(), convertInsight: vi.fn(), updateAction: vi.fn(), parseFeed: vi.fn(), confirmFeed: vi.fn(), runNow: vi.fn(),
  },
}));
vi.mock('../../utils/constants', () => ({ notifyFetchError: vi.fn(() => '网络错误') }));

import CpsWarRoomTab from './CpsWarRoomTab';

beforeAll(() => {
  // antd 的响应式栅格在 jsdom 里要 matchMedia
  window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, onchange: null, dispatchEvent() { return false; } }));
});
afterEach(() => { cleanup(); get.mockReset(); });

const base = {
  brief: { brief_date: '2026-11-05', mode: 'ai', headline: '深圳指尖断供仍是头号问题', body: '11 月新签回暖。', generated_at: '2026-11-06T01:10:00Z' },
  kpis: { actual_amount: 224000, actual_amount_vs_7d_pct: -21, new_sign: 2610, new_sign_prev7_avg: 1734, terminate: 642, terminate_per_new_pct: 24.6, quarter: { label: '本季度', p50: 22910000, p25: 22070000, p75: 23740000, realized_pct: 39.6 } },
  coverage: [{ key: 'pay_channel', name: '支付通道归属', coverage_pct: 0, effect: '无法按通道拆风险' }],
  scenarios: [{ ref: 'S0', label: '现状延续（模型基线）', target_month: '2027-05', base: 5783225, value: 5783225, delta: 0, basis: '队列模型 P50' }],
  unit_economics: { ok: true, ltv_gross: 166.79, ltv_net: 133.4, renewal_periods: 3.45, share_masked: true, formula: 'keep×(…)' },
  problems: [{ id: 1, insight_type: 'problem', priority: 'P0', title: '深圳指尖新签持续低于常态 89 天', evidence: '常态 913.5 单/日 → 现 0', impact_amount: 3011000, impact_month: '2027-05', impact_basis: '恢复常态回补', status: 'open', seen_days: 3, source: 'ai' }],
  opportunities: [],
  questions: [],
  actions: [],
  can_admin: false,
};

const renderTab = () => render(<MemoryRouter initialEntries={['/cps']}><CpsWarRoomTab /></MemoryRouter>);

test('AI 版：简报、P0、持续天数、模型计算的影响金额（增收标红）都在；分成口径对非授权人隐藏', async () => {
  get.mockResolvedValue({ code: 0, data: base });
  renderTab();
  await waitFor(() => expect(screen.getByText('深圳指尖断供仍是头号问题')).toBeTruthy());
  expect(screen.getByText(/AI 生成/)).toBeTruthy();
  expect(screen.getByText('深圳指尖新签持续低于常态 89 天')).toBeTruthy();
  expect(screen.getByText('已持续 3 天')).toBeTruthy();
  const amt = screen.getByText('+301.1 万元');
  expect(amt.style.color).toBe('var(--up)');
  expect(screen.getByText('分成口径仅成本授权人可见')).toBeTruthy();
  expect(screen.getByText(/支付通道归属 0%/)).toBeTruthy();
  expect(screen.queryByText(/立即生成/)).toBeNull();
});

test('规则版：标明「AI 未生成」', async () => {
  get.mockResolvedValue({ code: 0, data: { ...base, brief: { ...base.brief, mode: 'rule', ai_error: 'LLM 未配置', body: '（AI 未生成：LLM 未配置。）' } } });
  renderTab();
  await waitFor(() => expect(screen.getByText(/AI 未生成 · 规则版/)).toBeTruthy());
});

test('还没有简报时给空状态，而不是一片空白或报错', async () => {
  get.mockResolvedValue({ code: 0, data: { ...base, brief: null, kpis: null, problems: [] } });
  renderTab();
  await waitFor(() => expect(screen.getByText('今天的简报还没生成')).toBeTruthy());
});

test('加载失败：说清这不是「没有数据」', async () => {
  get.mockRejectedValue(new Error('boom'));
  renderTab();
  await waitFor(() => expect(screen.getByText('作战室没能加载出来')).toBeTruthy());
});
