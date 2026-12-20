import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ForecastAlertBanner from './ForecastAlertPanel';
import { AiDiagnosisCard, PathToTargetPanel } from './ForecastInsightPanel';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../hooks/useAuth', () => ({ api }));

const alerts = Array.from({ length: 4 }, (_, i) => ({
  id: i + 1, title: `告警标题 ${i + 1}`, level: i === 3 ? 'critical' : 'warning',
  message: `告警内容 ${i + 1}`, suggestion: `处理建议 ${i + 1}`,
}));
const renderPanel = (child) => render(<MemoryRouter initialEntries={['/forecast']}>{child}</MemoryRouter>);
beforeEach(() => {
  vi.stubGlobal('matchMedia', (q) => ({
    matches: q.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {},
  }));
  api.get.mockResolvedValue({ code: 0, data: alerts });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

test('告急标记可见，完整列表只在弹窗内出现，逐条确认后更新条数与级别', async () => {
  api.post.mockResolvedValue({ code: 0 });
  renderPanel(<ForecastAlertBanner isAdmin={false} />);
  const trigger = await screen.findByRole('button', { name: /预测告警 4 条.*告急/ });
  expect(trigger.textContent).toContain('预测告警 4 条（含告急）');
  expect(screen.queryByText('告警标题 1')).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: '规则' })).toBeNull();
  expect(screen.queryByRole('button', { name: '立即检测' })).toBeNull();
  fireEvent.click(trigger);
  const modal = await screen.findByRole('dialog');
  const items = within(modal).getAllByRole('article');
  expect(items).toHaveLength(4);
  expect(items[3].textContent).toContain('处理建议 4');
  fireEvent.click(within(items[3]).getByRole('button', { name: '已知悉' }));
  await waitFor(() => expect(within(modal).getAllByRole('article')).toHaveLength(3));
  expect(api.post).toHaveBeenCalledWith('/forecast/alerts/4/ack');
  expect(trigger.textContent).toContain('预测告警 3 条');
  expect(trigger.textContent).not.toContain('含告急');
});

test('批量确认保留失败项，管理员能直接检测，清空后仍可管理规则', async () => {
  api.post.mockImplementation(async (url) => {
    if (url.endsWith('/2/ack')) return { code: 1 };
    return { code: 0, data: { snapshots_saved: 1, new_alerts: 0 } };
  });
  renderPanel(<ForecastAlertBanner isAdmin />);
  fireEvent.click(await screen.findByRole('button', { name: '全部已知悉' }));
  await screen.findByRole('button', { name: /预测告警 1 条/ });
  expect(api.post.mock.calls.map(([url]) => url)).toEqual(alerts.map((a) => `/forecast/alerts/${a.id}/ack`));
  api.get.mockResolvedValue({ code: 0, data: [] });
  fireEvent.click(screen.getByRole('button', { name: '立即检测' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: /预测告警/ })).toBeNull());
  expect(api.post).toHaveBeenCalledWith('/forecast/alerts/check-now');
  fireEvent.click(screen.getByRole('button', { name: '规则' }));
  expect(await screen.findByRole('dialog', { name: '预测告警规则' })).toBeTruthy();
  expect(api.get).toHaveBeenCalledWith('/forecast/alert-rules');
});

test('达标路径只计有缺口的指标，弹窗展示所需环比与业务线分摊', async () => {
  renderPanel(<PathToTargetPanel indicators={[
    { name: '净利润', path_to_target: { gap: 0 } },
    { name: 'GMV', path_to_target: { gap: 200, year_target: 600, projected_total: 400,
      required_qoq_pct: 17, line_contributions: [{ name: '渠道甲', needed_extra: 100, share_pct: 50 }] } },
  ]} />);
  expect(screen.queryByText(/渠道甲/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /达标路径 · 1 项有缺口/ }));
  const modal = await screen.findByRole('dialog');
  expect(modal.textContent).toContain('剩余季度环比需达 17%');
  expect(modal.textContent).toContain('渠道甲 补');
  expect(modal.textContent).not.toContain('净利润');
});

test('诊断结果可重新打开，保留来源、归因与生成行动项的请求口径', async () => {
  const factors = { global_growth: 3 };
  const action = { title: '核对渠道', priority: 'high', description: '补录当天数据' };
  api.post.mockResolvedValueOnce({ code: 0, data: {
    conclusion: '本季增速放缓', generated_by: 'rule', causes: ['新签降低'], actions: [action],
  } }).mockResolvedValue({ code: 0 });
  renderPanel(<AiDiagnosisCard factors={factors} />);
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '开始诊断' }));
  const modal = await screen.findByRole('dialog');
  expect(api.post).toHaveBeenCalledWith('/ai/forecast-diagnosis', { factors });
  expect(await within(modal).findByText(/新签降低/)).toBeTruthy();
  expect(modal.textContent).toContain('规则诊断');
  fireEvent.click(modal.querySelector('.ant-modal-close'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByText('补录当天数据')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /AI 经营诊断.*本季增速放缓/ }));
  fireEvent.click(await screen.findByRole('button', { name: '一键生成行动项' }));
  expect(api.post).toHaveBeenLastCalledWith('/ai/materialize-actions', {
    source_type: 'forecast_diagnosis', actions: [action],
  });
  expect(api.post).toHaveBeenCalledTimes(2);
});

test('达到接口上限时仅确认本批，再次读取并展示剩余告警', async () => {
  const batch = Array.from({ length: 200 }, (_, i) => ({ ...alerts[0], id: i + 10 }));
  api.get.mockResolvedValueOnce({ code: 0, data: batch });
  api.post.mockResolvedValue({ code: 0 });
  renderPanel(<ForecastAlertBanner />);
  const acknowledge = await screen.findByRole('button', { name: '本批已知悉' });
  expect(api.get).toHaveBeenCalledWith('/forecast/alerts', { params: { status: 'open', limit: 200 } });
  expect(screen.queryByRole('button', { name: '全部已知悉' })).toBeNull();
  fireEvent.click(acknowledge);
  await screen.findByRole('button', { name: /预测告警 4 条/ });
  expect(api.post).toHaveBeenCalledTimes(200);
  expect(api.get).toHaveBeenCalledTimes(2);
});
