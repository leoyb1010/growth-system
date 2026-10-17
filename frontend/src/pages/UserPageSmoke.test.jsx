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

/** 页面冒烟（2026-10-17 M12）：用户管理挂载不崩 + 主路径「列表出用户 → 打开新增 → 什么都没填直接关，零打扰」。 */
const state = vi.hoisted(() => ({ calls: [] }));
const USERS = [
  { id: 1, username: 'synthetic_admin', name: '合成管理员', role: 'super_admin', status: 'active', dept_id: null, created_at: '2026-01-01T00:00:00Z' },
  { id: 2, username: 'synthetic_staff', name: '合成成员', role: 'dept_staff', status: 'active', dept_id: 1, Department: { id: 1, name: '拓展组' }, created_at: '2026-02-01T00:00:00Z' },
];
vi.mock('../hooks/useAuth', () => {
  const route = async (url) => {
    state.calls.push(url);
    if (url === '/users') return { code: 0, data: USERS };
    if (url === '/departments') return { code: 0, data: [{ id: 1, name: '拓展组' }] };
    return { code: 0, data: [] };
  };
  const api = { get: vi.fn(route), post: vi.fn(async () => ({ code: 0 })), put: vi.fn(async () => ({ code: 0 })), delete: vi.fn(async () => ({ code: 0 })) };
  const user = { id: 1, name: '合成管理员', role: 'super_admin' };
  return { api, useAuth: () => ({ api, user, isAdmin: true, role: user.role }) };
});
import UserPage from './UserPage';

beforeEach(() => {
  invalidateSharedRequests();   // 部门列表走共享缓存（15s），用例之间要清掉
  state.calls.length = 0;
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
});
afterEach(() => { Modal.destroyAll(); cleanup(); });

test('挂载不崩：拉 /users 并渲染用户', async () => {
  render(<MemoryRouter initialEntries={['/users']}><UserPage /></MemoryRouter>);
  expect(await screen.findAllByText('synthetic_staff')).not.toHaveLength(0);
  expect(state.calls).toContain('/users');
}, 30000);

test('主路径：打开新增用户，干净时点取消直接关、不弹确认', async () => {
  const confirm = vi.spyOn(Modal, 'confirm');
  render(<MemoryRouter initialEntries={['/users']}><UserPage /></MemoryRouter>);
  await screen.findAllByText('synthetic_staff');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /新增用户/ })); });
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('新增用户');
  const cancel = [...dialog.closest('.ant-modal-wrap').querySelectorAll('.ant-modal-footer button')].find((b) => /取\s*消|Cancel/.test(b.textContent));
  expect(cancel).toBeTruthy();
  await act(async () => { fireEvent.click(cancel); });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockRestore();
}, 30000);
