import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { message } from 'antd';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../hooks/useAuth', () => ({
  api, getAccessToken: () => null, useAuth: () => ({ isAdmin: true, role: 'super_admin' }),
}));
vi.mock('../components/WeeklyReportCanvas', () => ({
  default: ({ editing, onEdit, onHide }) => editing ? (
    <div>
      <button onClick={() => onEdit('works.0.now', '新文案')}>改首项</button>
      <button onClick={() => onHide('project_progress#1', true)}>隐藏首项</button>
    </div>
  ) : <span>已载入画布</span>,
}));
import WeeklyReportPage from './WeeklyReportPage';

const projects = [{ id: 1, name: '甲' }, { id: 2, name: '乙' }];
const content = { content_rev: 1, project_progress: projects };
const report = { id: 8, week_start: '2026-10-05', week_end: '2026-10-11', content };
const generate = () => screen.getByRole('button', { name: '生成周报' });
const edit = () => fireEvent.click(screen.getByRole('button', { name: /^编辑内容$/ }));
const mount = () => render(<MemoryRouter initialEntries={['/weekly-reports']}><WeeklyReportPage /></MemoryRouter>);

beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  api.get.mockReset().mockImplementation(async url => ({ code: 0, data: url.endsWith('/latest') ? report : [] }));
  api.post.mockReset();
  api.put.mockReset();
});
afterEach(() => { message.destroy(); cleanup(); });

test('首次请求中和故障时都禁用生成，重试确认确实为空才开放', async () => {
  let reject;
  const pending = new Promise((_, fail) => { reject = fail; });
  api.get.mockImplementation(url => url.endsWith('/latest') ? pending : Promise.resolve({ code: 0, data: [] }));
  mount();
  expect(generate().disabled).toBe(true);
  fireEvent.click(generate());
  expect(api.post).not.toHaveBeenCalled();
  await act(async () => reject({ __status: 500, code: 1, message: '读取失败' }));
  expect(generate().disabled).toBe(true);
  api.get.mockRejectedValueOnce({ __status: 400, code: 1, message: '暂无周报数据' });
  fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
  await waitFor(() => expect(generate().disabled).toBe(false));
  expect(screen.getByText('还没有周报')).toBeTruthy();
});

test('隐藏首项后继续编辑，下一次 PUT 基于服务端稳定键和新版本', async () => {
  const normalized = {
    content_rev: 2,
    project_progress: [{ ...projects[0], _hidden: true }, projects[1]],
    png_overrides: { works: { 'project_progress#1': { now: '新文案' } } },
  };
  api.put.mockResolvedValueOnce({ code: 0, data: { content_json: normalized, content_rev: 2 } })
    .mockRejectedValueOnce({ code: 409, message: '版本冲突' });
  mount();
  await screen.findByText('已载入画布');
  edit();
  expect(generate().disabled).toBe(true);
  fireEvent.click(screen.getByText('改首项'));
  fireEvent.click(screen.getByText('隐藏首项'));
  fireEvent.click(screen.getByRole('button', { name: /^保存/ }));
  await screen.findByText('已载入画布');
  edit();
  fireEvent.click(screen.getByText('改首项'));
  fireEvent.click(screen.getByRole('button', { name: /^保存/ }));
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
  expect(api.put.mock.calls[1][1]).toMatchObject({
    base_rev: 2,
    content_json: { project_progress: normalized.project_progress, png_overrides: {
      works: { 'project_progress#1': { now: '新文案' }, 0: { now: '新文案' } },
    } },
  });
  expect(screen.getByText('改首项')).toBeTruthy();
});
