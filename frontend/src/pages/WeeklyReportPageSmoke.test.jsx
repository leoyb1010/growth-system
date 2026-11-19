import React from 'react';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Modal } from 'antd';
import { invalidateSharedRequests } from '../utils/sharedRequest';
import dayjs from 'dayjs';
import isoWeek from 'dayjs/plugin/isoWeek';
import quarterOfYear from 'dayjs/plugin/quarterOfYear';
import relativeTime from 'dayjs/plugin/relativeTime';
import isSameOrAfter from 'dayjs/plugin/isSameOrAfter';
import customParseFormat from 'dayjs/plugin/customParseFormat';

// 与 src/index.jsx 同一组 dayjs 插件（页面依赖 isoWeekday / quarter 等）
[isoWeek, quarterOfYear, relativeTime, isSameOrAfter, customParseFormat].forEach((p) => dayjs.extend(p));

/**
 * 页面冒烟（2026-10-17 M12）：周报页（1600 行，此前 0 测试）挂载不崩 + 主路径「历史周报 → 查看 → 弹层里出明细」。
 * 删掉旧编辑模式后，历史弹层走的就是只读明细渲染（renderReportContent），这条路径顺带把它跑一遍。
 * iframe 画布（WeeklyReportCanvas）在 jsdom 里没有意义，换成占位。
 */
const state = vi.hoisted(() => ({ calls: [] }));
const CONTENT = {
  week_start: '2026-10-05', week_end: '2026-10-11', generated_at: '2026-10-12 09:00',
  week_conclusion: '合成结论：本周 GMV 领先进度',
  project_progress: [{ dept_name: '拓展组', name: '合成项目甲', progress_pct: 60, status: '进行中', weekly_progress: '合成进展' }],
  next_week_key_work: [{ dept_name: '拓展组', name: '合成项目甲', progress_pct: 60, status: '进行中', next_week_focus: '合成下周重点' }],
  risk_and_warnings: { risk_projects: [], severe_warnings: [] },
  new_achievements: [],
};
const REPORT = { id: 5, week_start: '2026-10-05', week_end: '2026-10-11', generated_at: '2026-10-12 09:00', content: CONTENT };
vi.mock('../hooks/useAuth', () => {
  const route = async (url) => {
    state.calls.push(url);
    if (url === '/weekly-reports') return { code: 0, data: [REPORT] };
    if (url === '/weekly-reports/latest') return { code: 0, data: REPORT };
    if (url === '/weekly-reports/5') return { code: 0, data: REPORT };
    return { code: 0, data: [] };
  };
  const api = { get: vi.fn(route), post: vi.fn(async () => ({ code: 0 })), put: vi.fn(async () => ({ code: 0 })), delete: vi.fn(async () => ({ code: 0 })) };
  const user = { id: 1, name: '合成管理员', role: 'super_admin' };
  return { api, getAccessToken: () => null, useAuth: () => ({ api, user, isAdmin: true, role: user.role }) };
});
vi.mock('../components/WeeklyReportCanvas', () => ({ default: ({ reportId, editing }) => <div data-testid="canvas">{`画布 #${reportId}${editing ? ' 编辑中' : ''}`}</div> }));
import WeeklyReportPage from './WeeklyReportPage';
import { api } from '../hooks/useAuth';

beforeEach(() => {
  invalidateSharedRequests();   // 部门列表走共享缓存（15s），用例之间要清掉
  state.calls.length = 0;
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
});
afterEach(() => { Modal.destroyAll(); cleanup(); });

test('挂载不崩：拉最新周报并把 id 交给画布', async () => {
  render(<MemoryRouter initialEntries={['/weekly-reports']}><WeeklyReportPage /></MemoryRouter>);
  expect((await screen.findByTestId('canvas')).textContent).toBe('画布 #5');
  expect(state.calls).toEqual(expect.arrayContaining(['/weekly-reports', '/weekly-reports/latest']));
}, 30000);

test('主路径：进入就地编辑再取消（无改动不询问）；历史周报 → 查看 → 弹层出只读明细', async () => {
  render(<MemoryRouter initialEntries={['/weekly-reports']}><WeeklyReportPage /></MemoryRouter>);
  await screen.findByTestId('canvas');
  await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /编辑内容/ })[0]); });
  expect(screen.getByTestId('canvas').textContent).toContain('编辑中');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /取\s*消/ })); });
  await waitFor(() => expect(screen.getByTestId('canvas').textContent).toBe('画布 #5'));

  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: '历史周报' })); });
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /查\s*看/ })); });
  await waitFor(() => expect(state.calls).toContain('/weekly-reports/5'));
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('周报：2026-10-05 至 2026-10-11');
  expect(dialog.textContent).toContain('合成结论：本周 GMV 领先进度');
  expect(dialog.textContent).toContain('合成进展');
  expect(dialog.textContent).toContain('合成下周重点');
  expect(dialog.textContent).not.toContain('编辑中');
}, 30000);

test('历史周报加载时禁用导出，关闭再打开后旧响应不会覆盖最新错误，重试可恢复', async () => {
  render(<MemoryRouter initialEntries={['/weekly-reports']}><WeeklyReportPage /></MemoryRouter>);
  await screen.findByTestId('canvas');
  fireEvent.click(screen.getByRole('tab', { name: '历史周报' }));
  const view = await screen.findByRole('button', { name: /查\s*看/ });
  let finish;
  api.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(view);
  await screen.findByText('正在加载周报…');
  expect(screen.getByRole('button', { name: '导出 MD' }).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /^关\s*闭$/ }));
  api.get.mockRejectedValueOnce(new Error('离线测试'));
  fireEvent.click(view);
  await screen.findByText('周报详情加载失败');
  await act(async () => finish({ code: 0, data: REPORT }));
  expect(screen.getByText('周报详情加载失败')).toBeTruthy();
  expect(screen.queryByText('周报：2026-10-05 至 2026-10-11')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
  await screen.findByText('周报：2026-10-05 至 2026-10-11');
}, 30000);
