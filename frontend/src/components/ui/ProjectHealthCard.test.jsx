import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * AI 体检卡：后端由另一条工作流实现，前端必须
 *  ① 接口不存在（404）时安静退场（不渲染、不报错），并记住，不再反复请求；
 *  ② data:null 给「运行体检」，运行中给进度态，跑完显示根因 / 延展 / 依赖 / 建议；
 *  ③ 「有用 / 没用」与「转成行动项」打到约定的接口。
 */
const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('../../hooks/useAuth', () => ({ api: { get: (...a) => h.get(...a), post: (...a) => h.post(...a) } }));
vi.mock('antd', () => ({
  Button: ({ children, onClick, loading, ...rest }) => <button type="button" onClick={onClick} aria-pressed={rest['aria-pressed']}>{children}</button>,
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

const CHECK = {
  id: 7, project_id: 1, created_at: new Date().toISOString(), model: 'gemini-3.8', confidence: '中',
  root_cause: '法务审核排队 9 天', followthrough: { last_next_action: '催法务', fulfilled: false, note: '没有催' },
  extension: { next_steps: ['签下后 2–3 周才有首单'], knock_on: [], dependencies: ['结算接口要运营组排期'], risks: [] },
  gap_contribution: { amount_wan: 180, note: '对拓展组 Q4 缺口' },
  suggestions: [{ title: '本周找法务负责人定时间', owner_user_id: 3, owner_name: '张三', due_date: '2026-10-16' }],
  feedback: null, stale: false,
};

let mod;
beforeEach(async () => {
  vi.resetModules();
  h.get.mockReset(); h.post.mockReset();
  mod = await import('./ProjectHealthCard');
});
afterEach(cleanup);

function Harness({ pid = 1 }) {
  const health = mod.useProjectHealthCheck(pid, true);
  const Card = mod.default;
  return <div data-testid="wrap" data-state={health.state}><Card health={health} canRun canAdopt /></div>;
}

test('① 404：卡片不渲染；同一会话再打开别的项目不再请求', async () => {
  h.get.mockRejectedValue({ message: '服务返回 404', __status: 404, __kind: 'http' });
  const { rerender } = render(<Harness pid={1} />);
  await waitFor(() => expect(screen.getByTestId('wrap').dataset.state).toBe('unavailable'));
  expect(screen.getByTestId('wrap').textContent).toBe('');
  rerender(<Harness pid={2} />);
  await waitFor(() => expect(screen.getByTestId('wrap').dataset.state).toBe('unavailable'));
  expect(h.get).toHaveBeenCalledTimes(1);
});

test('①b 路由不存在时 Express 回 HTML，拦截器 reject 的是字符串：同样安静退场', async () => {
  h.get.mockRejectedValue('<!DOCTYPE html><pre>Cannot GET /api/projects/1/health-check/latest</pre>');
  render(<Harness pid={1} />);
  await waitFor(() => expect(screen.getByTestId('wrap').dataset.state).toBe('unavailable'));
  expect(screen.getByTestId('wrap').textContent).toBe('');
});

test('② data:null → 运行体检 → 显示结果', async () => {
  h.get.mockResolvedValue({ code: 0, data: null });
  let resolveRun;
  h.post.mockImplementation(() => new Promise((r) => { resolveRun = r; }));
  render(<Harness />);
  await screen.findByText('还没有体检过');
  fireEvent.click(screen.getByText('运行体检'));
  await screen.findByText(/体检中/);
  expect(h.post.mock.calls[0][0]).toBe('/projects/1/health-check');
  await act(async () => { resolveRun({ code: 0, data: CHECK }); });
  await screen.findByText('法务审核排队 9 天');
  const text = screen.getByTestId('wrap').textContent;
  expect(text).toMatch(/gemini-3\.8 · 置信 中/);
  expect(text).toMatch(/上次「催法务」没有兑现/);
  expect(text).toMatch(/结算接口要运营组排期/);
  expect(text).toMatch(/本周找法务负责人定时间（张三 · 10\/16）/);
});

test('③ 有用 / 转成行动项打到约定接口', async () => {
  h.get.mockResolvedValue({ code: 0, data: CHECK });
  h.post.mockResolvedValue({ code: 0, data: {} });
  render(<Harness />);
  await screen.findByText('法务审核排队 9 天');
  await act(async () => { fireEvent.click(screen.getByText('有用')); });
  expect(h.post).toHaveBeenCalledWith('/projects/1/health-check/7/feedback', { useful: true });
  expect(screen.getByText('有用').getAttribute('aria-pressed')).toBe('true');
  await act(async () => { fireEvent.click(screen.getByText('转成行动项')); });
  expect(h.post).toHaveBeenCalledWith('/projects/1/health-check/7/actions', { suggestion_index: 0 });
  await screen.findByText('已转行动项');
});

test('④ 读取失败（500）不当成「没有体检」，给重试', async () => {
  h.get.mockRejectedValue({ message: '服务端出错', __status: 500, __kind: 'http' });
  render(<Harness />);
  await screen.findByText('服务端出错');
  expect(screen.getByText('重试')).toBeTruthy();
});
