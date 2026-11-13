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
 * 页面冒烟（2026-10-17 M12）：重点工作页挂载不崩 + 主路径「列表出项目 → 新增弹层填一半关闭」。
 * 本页自管未保存（新增存草稿，dirty={false} 退出外壳守卫）：关闭只问一次「确认关闭？」，不能叠外壳的「放弃未保存的修改？」。
 */
const state = vi.hoisted(() => ({ calls: [] }));
const PROJECTS = [
  { id: 21, dept_id: 1, quarter: 'Q4', year: 2026, type: '重点项目', name: '合成项目甲', owner_name: '合成管理员', owner_user_id: 1, progress_pct: 40, status: '进行中', priority: '高', updated_at: '2026-10-16T08:00:00Z', Department: { id: 1, name: '拓展组' } },
];
vi.mock('../hooks/useAuth', () => {
  const route = async (url) => {
    state.calls.push(url);
    if (url === '/projects') return { code: 0, data: PROJECTS };
    if (url === '/departments') return { code: 0, data: [{ id: 1, name: '拓展组' }] };
    if (url === '/users/options') return { code: 0, data: [{ id: 1, name: '合成管理员', role: 'super_admin' }] };
    return { code: 0, data: [] };
  };
  const api = { get: vi.fn(route), post: vi.fn(async () => ({ code: 0 })), put: vi.fn(async () => ({ code: 0 })), delete: vi.fn(async () => ({ code: 0 })) };
  const user = { id: 1, name: '合成管理员', role: 'super_admin' };
  return { api, useAuth: () => ({ api, user, isAdmin: true, role: user.role }) };
});
import ProjectPage from './ProjectPage';

beforeEach(() => {
  invalidateSharedRequests();   // 部门列表走共享缓存（15s），用例之间要清掉
  state.calls.length = 0;
  try { localStorage.clear(); } catch (e) { /* jsdom */ }
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
});
afterEach(() => { Modal.destroyAll(); cleanup(); });

test('挂载不崩：拉 /projects 并渲染项目', async () => {
  render(<MemoryRouter initialEntries={['/projects']}><ProjectPage /></MemoryRouter>);
  expect(await screen.findAllByText('合成项目甲')).not.toHaveLength(0);
  expect(state.calls).toContain('/projects');
}, 30000);

test('主路径：新增项目填了项目名后关闭，只问一次「确认关闭？」（存草稿），不叠外壳确认', async () => {
  const confirm = vi.spyOn(Modal, 'confirm');
  render(<MemoryRouter initialEntries={['/projects']}><ProjectPage /></MemoryRouter>);
  await screen.findAllByText('合成项目甲');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /新增项目/ })); });
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('新增项目');
  const name = dialog.querySelector('input[id$="name"]:not([id$="owner_name"])');
  expect(name).toBeTruthy();
  await act(async () => { fireEvent.change(name, { target: { value: '写了一半的项目' } }); });
  await act(async () => { fireEvent.click(dialog.closest('.ant-modal-wrap').querySelector('.ant-modal-close')); });
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(confirm.mock.calls[0][0].title).toBe('确认关闭？');
  confirm.mockRestore();
}, 30000);

test('focus deep link opens the requested project detail after the authorized period list loads', async () => {
  window.history.replaceState({}, '', '/projects?focus=21&year=2026&quarter=Q4');
  render(<MemoryRouter initialEntries={['/projects?focus=21&year=2026&quarter=Q4']}><ProjectPage /></MemoryRouter>);
  await waitFor(() => expect(screen.queryAllByRole('dialog').some(dialog => dialog.textContent.includes('合成项目甲'))).toBe(true));
  expect(state.calls).toContain('/projects');
  window.history.replaceState({}, '', '/');
}, 30000);
