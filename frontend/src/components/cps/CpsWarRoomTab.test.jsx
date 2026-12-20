import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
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

import CpsWarRoomTab, { ScenarioWidget } from './CpsWarRoomTab';
import { warRoomApi } from '../../services/cpsWarRoomService';
import { notifyFetchError } from '../../utils/constants';

beforeAll(() => {
  // antd 的响应式栅格在 jsdom 里要 matchMedia
  vi.stubGlobal('matchMedia', (q) => ({ matches: q.includes('prefers-reduced-motion'), media: q, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, onchange: null, dispatchEvent() { return false; } }));
});
afterAll(() => vi.unstubAllGlobals());
afterEach(() => { cleanup(); vi.clearAllMocks(); get.mockReset(); });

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

async function closeDialog() {
  fireEvent.click(screen.getByRole('dialog').querySelector('.ant-modal-close'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

test('AI 版：简报、P0、持续天数、模型计算的影响金额（增收标红）都在；分成口径对非授权人隐藏', async () => {
  get.mockResolvedValue({ code: 0, data: base });
  renderTab();
  await waitFor(() => expect(screen.getByText('深圳指尖断供仍是头号问题')).toBeTruthy());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByTestId('wr-brief')).toBeNull();
  expect(screen.queryByText(base.brief.body)).toBeNull();
  expect(screen.queryByTestId('wr-insight')).toBeNull();
  expect(screen.getByRole('group', { name: '核心指标' }).children).toHaveLength(4);
  expect(screen.getByRole('group', { name: '作战室简报与行动' }).children).toHaveLength(4);
  const problems = screen.getByRole('button', { name: /待解决问题 \(1\)/ });
  expect(problems.textContent).toContain('P0 · 1 项');
  fireEvent.click(screen.getByRole('button', { name: /今日简报/ }));
  expect(await screen.findByRole('dialog', { name: '今日简报' })).toBeTruthy();
  expect(screen.getByText(/AI 生成/)).toBeTruthy();
  expect(screen.getByText(base.brief.body)).toBeTruthy();
  expect(screen.getByText(/支付通道归属 0%/)).toBeTruthy();
  await closeDialog();
  fireEvent.click(problems);
  expect(await screen.findByRole('dialog', { name: '待解决问题' })).toBeTruthy();
  expect(screen.getByText('P0')).toBeTruthy();
  expect(screen.getByText('深圳指尖新签持续低于常态 89 天')).toBeTruthy();
  expect(screen.getByText('已持续 3 天')).toBeTruthy();
  const amt = screen.getByText('+301.1 万元');
  expect(amt.style.color).toBe('var(--up)');
  expect(screen.getByText('分成口径仅成本授权人可见')).toBeTruthy();
  expect(screen.getByText('常态 913.5 单/日 → 现 0')).toBeTruthy();
  expect(screen.queryByText(/立即生成/)).toBeNull();
});

test('空台账显示转入指引，刷新后展示事项与复盘入口', async () => {
  get.mockResolvedValueOnce({ code: 0, data: base }).mockResolvedValueOnce({
    code: 0, data: { ...base, actions: [{ id: 21, title: '核对签约', status: 'open' }] },
  });
  renderTab();
  expect(await screen.findByText('还没有事项')).toBeTruthy();
  expect(screen.getByText(/在上面的问题或机会里/)).toBeTruthy();
  expect(screen.queryByRole('table')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ }));
  const ledger = await screen.findByRole('table');
  expect(within(ledger).getByText('核对签约')).toBeTruthy();
  expect(within(ledger).getByRole('button', { name: '写复盘' })).toBeTruthy();
  expect(screen.queryByText('还没有事项')).toBeNull();
});

test('规则版：标明「AI 未生成」', async () => {
  get.mockResolvedValue({ code: 0, data: { ...base, brief: { ...base.brief, mode: 'rule', ai_error: 'LLM 未配置', body: '（AI 未生成：LLM 未配置。）' } } });
  renderTab();
  fireEvent.click(await screen.findByRole('button', { name: /今日简报/ }));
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

test('判断和机会分开查看，机会可转事项或忽略', async () => {
  const opportunity = { id: 12, title: '续费增长', suggested_action: '核对渠道', status: 'open' };
  get.mockResolvedValue({ code: 0, data: {
    ...base, opportunities: [opportunity], questions: [{ id: 13, title: '核对费用' }],
  } });
  warRoomApi.convertInsight.mockResolvedValue({ code: 0 });
  warRoomApi.updateInsight.mockResolvedValue({ code: 0 });
  renderTab();
  const questions = await screen.findByRole('button', { name: /需要你判断的 \(1\)/ });
  expect(screen.queryByText('核对费用')).toBeNull();
  fireEvent.click(questions);
  expect(await screen.findByText('核对费用')).toBeTruthy();
  expect(screen.queryByText('续费增长')).toBeNull();
  await closeDialog();
  fireEvent.click(screen.getByRole('button', { name: /机会 \(1\)/ }));
  const list = await screen.findByRole('dialog', { name: '机会' });
  expect(within(list).getByText('续费增长')).toBeTruthy();
  fireEvent.click(within(list).getByRole('button', { name: '转为事项' }));
  const editor = (await screen.findByRole('button', { name: '加入台账' })).closest('[role=dialog]');
  expect(within(editor).getByText('转为事项')).toBeTruthy();
  fireEvent.click(within(editor).getByRole('button', { name: '加入台账' }));
  await waitFor(() => expect(warRoomApi.convertInsight).toHaveBeenCalledWith(12, {
    title: '核对渠道', owner_name: null, review_date: null,
  }));
  await waitFor(() => expect(screen.queryByRole('button', { name: '加入台账' })).toBeNull());
  fireEvent.click(within(list).getByRole('button', { name: /忽\s*略/ }));
  expect(warRoomApi.updateInsight).toHaveBeenCalledWith(12, { status: 'dismissed' });
});

test('已转事项的问题可从弹窗提交复盘，关联真实台账 ID 和状态', async () => {
  const action = { id: 9, title: '解决断供', status: 'doing' };
  get.mockResolvedValue({ code: 0, data: {
    ...base, actions: [action], problems: [{ ...base.problems[0], status: 'converted', action_id: 9 }],
  } });
  warRoomApi.updateAction.mockResolvedValue({ code: 0 });
  renderTab();
  fireEvent.click(await screen.findByRole('button', { name: /待解决问题/ }));
  const list = await screen.findByRole('dialog', { name: '待解决问题' });
  expect(within(list).getByRole('combobox', { name: '事项状态' })).toBeTruthy();
  fireEvent.click(within(list).getByRole('button', { name: '写复盘' }));
  const review = (await screen.findByRole('button', { name: /保\s*存/ })).closest('[role=dialog]');
  expect(within(review).getByText('写复盘')).toBeTruthy();
  fireEvent.change(within(review).getByRole('textbox'), { target: { value: '已复核实际影响' } });
  fireEvent.click(within(review).getByRole('button', { name: /保\s*存/ }));
  await waitFor(() => expect(warRoomApi.updateAction).toHaveBeenCalledWith(9, {
    review_conclusion: '已复核实际影响', status: 'doing',
  }));
});

test('没有季度预测时保留 P50 空读数，空列表也能打开确认', async () => {
  get.mockResolvedValue({ code: 0, data: { ...base, kpis: { ...base.kpis, quarter: null } } });
  renderTab();
  const band = await screen.findByRole('group', { name: '核心指标' });
  expect(band.children).toHaveLength(4);
  expect(band.lastElementChild.textContent).toContain('本季实收 P50—');
  fireEvent.click(screen.getByRole('button', { name: /机会 \(0\)/ }));
  expect((await screen.findByRole('dialog')).textContent).toContain('今天没有识别出机会');
});

test('自定义计算保留前一情景，切回预设时忽略迟到的响应和错误', async () => {
  let resolve;
  warRoomApi.scenario.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  render(<ScenarioWidget presets={[...base.scenarios, { ...base.scenarios[0], ref: 'S1', label: '提高新签', value: 160000 }]} />);
  const result = screen.getByTestId('wr-scenario-result');
  expect(result.querySelector('.value-commit')).toBeNull();
  fireEvent.click(screen.getByText('提高新签'));
  const previous = result.querySelector('.wr-scenario-primary');
  expect(previous.textContent).toBe('16.0 万元');
  expect([...result.querySelectorAll('.value-commit')]).toEqual([previous]);
  fireEvent.click(screen.getByText('自定义日均新签'));
  expect(result.getAttribute('aria-busy')).toBe('true');
  expect(result.querySelector('.value-commit')).toBeNull();
  expect(result.querySelector('.wr-scenario-primary')).toBe(previous);
  await waitFor(() => expect(warRoomApi.scenario).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('现状延续（模型基线）'));
  expect(result.getAttribute('aria-busy')).toBe('false');
  await act(async () => { resolve({ code: 1, message: '旧请求失败' }); });
  expect(screen.queryByText(/旧请求失败/)).toBeNull();
  expect(result.querySelector('.wr-scenario-primary').textContent).toBe('578.3 万元');
});

test('重复点自定义不请求，只有基线数值或月份变化才按当前日均重算', async () => {
  vi.useFakeTimers();
  try {
    const baseline = base.scenarios[0];
    const view = render(<ScenarioWidget presets={[baseline]} />);
    warRoomApi.scenario.mockResolvedValue({
      code: 0, data: { ok: true, target: { month: baseline.target_month, scenario: 190000, delta: 70000, base: 120000 } },
    });
    const custom = screen.getByText('自定义日均新签');
    const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(301); });
    fireEvent.click(custom);
    await flush();
    expect(warRoomApi.scenario).toHaveBeenCalledTimes(1);
    fireEvent.click(custom);
    view.rerender(<ScenarioWidget presets={[{ ...baseline }]} />);
    await flush();
    expect(warRoomApi.scenario).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowRight', keyCode: 39 });
    await flush();
    expect(warRoomApi.scenario).toHaveBeenLastCalledWith({ type: 'total_daily', daily: 1350 });
    const updated = { ...baseline, value: baseline.value + 1 };
    view.rerender(<ScenarioWidget presets={[updated]} />);
    await flush();
    expect(warRoomApi.scenario).toHaveBeenCalledTimes(3);
    view.rerender(<ScenarioWidget presets={[{ ...updated, target_month: '2027-06' }]} />);
    await flush();
    expect(warRoomApi.scenario).toHaveBeenCalledTimes(4);
    expect(warRoomApi.scenario).toHaveBeenLastCalledWith({ type: 'total_daily', daily: 1350 });
    expect(screen.getByTestId('wr-scenario-result').querySelector('.value-commit')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test('放弃投喂后迟到的解析不能覆盖新草稿，卸载后的异常不弹提示', async () => {
  get.mockResolvedValue({ code: 0, data: base });
  const view = renderTab();
  const input = await screen.findByLabelText('投喂文字');
  const parse = screen.getByRole('button', { name: '交给 AI 整理' });
  let late, fail;
  const response = (title) => ({ code: 0, data: { mode: 'ai', draft: { title } } });
  warRoomApi.parseFeed.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }))
    .mockResolvedValueOnce(response('新草稿'))
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  fireEvent.change(input, { target: { value: '旧材料' } });
  fireEvent.click(parse);
  fireEvent.click(screen.getByRole('button', { name: /放\s*弃/ }));
  fireEvent.change(input, { target: { value: '新材料' } });
  fireEvent.click(parse);
  await screen.findByDisplayValue('新草稿');
  await act(async () => { late(response('旧草稿')); });
  expect(screen.getByDisplayValue('新草稿')).toBeTruthy();
  expect(screen.queryByDisplayValue('旧草稿')).toBeNull();
  fireEvent.click(parse);
  view.unmount();
  await act(async () => { fail(new Error('迟到异常')); });
  expect(notifyFetchError).not.toHaveBeenCalled();
});
