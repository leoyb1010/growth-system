import React from 'react';
import { Modal } from 'antd';
import ProjectDetailModal from './ProjectDetailModal';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';

/**
 * 项目详情弹层（方案 demo B）
 *  · 四个页签：概览 / 风险与行动 / 商机 / 更新记录（日历换成按天分组的时间线）
 *  · 概览四格：进度 / 时间进度 / 落后(pp) / 缺口贡献
 *  · 页脚：左「编辑」，右「···」+ 主按钮「今日更新」；「···」里删除排最后
 *  · 体检接口不存在时卡片不出现，「···」退回「AI 诊断」
 */
const h = vi.hoisted(() => ({ get: vi.fn() }));
// useAuth：标题里的「问一下」按钮读登录态（未登录 = 不渲染），这里给空登录态
vi.mock('../../hooks/useAuth', () => ({ api: { get: (...a) => h.get(...a), post: vi.fn(), patch: vi.fn() }, useAuth: () => null }));
vi.mock('../../services/aiService', () => ({ fetchAIAnalyze: vi.fn() }));

beforeAll(() => {
  window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  if (!window.ResizeObserver) window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(() => {
  Modal.destroyAll();
  cleanup();
});

const LOGS = [
  { id: 1, update_date: '2026-10-12', created_at: '2026-10-12T02:24:00Z', status: '风险', progress_pct: 35, progress_content: '[10/12] 法务约了周三\n[10/08] 卡在法务' },
  { id: 2, update_date: '2026-10-08', created_at: '2026-10-08T03:00:00Z', status: '进行中', progress_pct: 30, progress_content: '[10/08] 卡在法务' },
];
h.get.mockImplementation((url) => {
  if (/health-check/.test(url)) return Promise.reject('<pre>Cannot GET /api/projects/9/health-check/latest</pre>');
  if (/update-logs/.test(url)) return Promise.resolve({ code: 0, data: LOGS });
  if (/compass\/status/.test(url)) return Promise.resolve({ code: 0, data: { reachable: false } });
  return Promise.resolve({ code: 0, data: [] });
});

const RECORD = {
  id: 9, name: '渠道分销 2.0 签约', status: '风险', owner_name: '张三', Department: { name: '拓展组' },
  due_date: '2026-10-31', days_until_due: 19, updated_at: '2026-10-08T02:00:00Z', progress_pct: 35, time_progress: 58,
  weekly_progress: '两家头部渠道合同卡在法务', type: '渠道合作', priority: '高', year: 2026, quarter: 'Q4',
};

function renderModal(props = {}) {
  const handlers = { onEdit: vi.fn(), onToday: vi.fn(), onDelete: vi.fn(), onClose: vi.fn() };
  render(<MemoryRouter><ProjectDetailModal open record={RECORD} canUpdate canDelete canQuickUpdate canUseAi canAdoptOpp {...handlers} {...props} /></MemoryRouter>);
  return handlers;
}

test('tabs, KPI row and footer follow demo B', async () => {
  const hd = renderModal();
  const dialog = await screen.findByRole('dialog');
  ['概览', '风险与行动', '商机'].forEach((t) => expect(within(dialog).getByRole('tab', { name: new RegExp(`^${t}`) })).toBeTruthy());
  await waitFor(() => expect(within(dialog).getByRole('tab', { name: /^更新记录 2/ })).toBeTruthy());
  expect(dialog.textContent).toMatch(/张三 · 拓展组 · 到期 10\/31/);
  expect(dialog.textContent).toMatch(/时间进度58%/);
  expect(dialog.textContent).toMatch(/落后−23pp/);
  expect(dialog.textContent).toMatch(/缺口贡献—/);
  // 体检接口不存在：没有 AI 体检卡
  expect(dialog.textContent).not.toMatch(/AI 体检/);
  const foot = dialog.querySelector('.pd-foot');
  const buttons = [...foot.querySelectorAll('button')].map((b) => b.textContent.replace(/\s/g, '') || b.getAttribute('aria-label'));
  expect(buttons).toEqual(['编辑', '更多操作', '今日更新']);
  expect(foot.querySelector('.ant-btn-primary').textContent.replace(/\s/g, '')).toBe('今日更新');
  fireEvent.click(within(foot).getByText(/今日更新/));
  expect(hd.onToday).toHaveBeenCalledWith(RECORD);
});

test('更多菜单：体检接口不在时退回 AI 诊断；删除排最后', async () => {
  renderModal();
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(h.get).toHaveBeenCalledWith('/projects/9/health-check/latest'));
  fireEvent.click(within(dialog).getByRole('button', { name: '更多操作' }));
  const items = await screen.findAllByRole('menuitem');
  const labels = items.map((i) => i.textContent);
  expect(labels).toContain('AI 诊断');
  expect(labels).toContain('搜商机');
  expect(labels).not.toContain('重新体检');
  expect(labels[labels.length - 1]).toBe('删除');
});

test('更新记录：按天分组，只摘当天那一段', async () => {
  renderModal();
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(within(dialog).getByRole('tab', { name: /^更新记录 2/ })).toBeTruthy());
  fireEvent.click(within(dialog).getByRole('tab', { name: /^更新记录/ }));
  const days = await waitFor(() => { const d = dialog.querySelectorAll('.pd-tl-day'); expect(d.length).toBe(2); return d; });
  expect(days[0].textContent).toMatch(/^10\/12/);
  expect(days[0].querySelector('.pd-tl-body').textContent).toBe('法务约了周三');
});

test('持续运营详情以当前周期目标为主，历史目标单独保留，无目标时不推断完成率', async () => {
  h.get.mockImplementationOnce(() => Promise.resolve({ code: 0, data: [] }));
  renderModal({ record: { ...RECORD, management_mode: 'continuous', operating_status: '待评估', operating_status_reason: '本季尚未设定可验证的检查点', cycle_goal: null, goal_period: { year: 2027, quarter: 'Q1' } } });
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('2027 Q1 · 本季目标');
  expect(dialog.textContent).toContain('本季尚未设定可验证的检查点');
  expect(dialog.textContent).toContain('历史总体进度 35%');
  expect(dialog.textContent).not.toContain('落后−23pp');
  expect(dialog.textContent).not.toContain('时间进度58%');
  await waitFor(() => expect(h.get).toHaveBeenCalledWith('/projects/9/cycle-goals'));
});
