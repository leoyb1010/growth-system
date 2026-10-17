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
 * 页面冒烟（2026-10-17 M12）：KPI 页挂载不崩 + 主路径「看到本季指标 → 打开新增弹层 → 填了一半关闭先确认」。
 * 只 mock 接口与登录态，antd / 路由 / 权限 / 格式化都用真的。
 */
const state = vi.hoisted(() => ({ calls: [] }));
const KPI_ROWS = [
  { id: 11, dept_id: 1, year: 2026, quarter: 'Q4', indicator_name: 'GMV', target: 3000, actual: 1200, unit: '万元', completion_rate: 40, progress_status: 'behind', Department: { id: 1, name: '拓展组' } },
];
vi.mock('../hooks/useAuth', () => {
  const route = async (url) => {
    state.calls.push(url);
    if (url === '/kpis') return { code: 0, data: KPI_ROWS };
    if (url === '/departments') return { code: 0, data: [{ id: 1, name: '拓展组' }] };
    return { code: 0, data: [] };
  };
  const api = { get: vi.fn(route), post: vi.fn(async () => ({ code: 0 })), put: vi.fn(async () => ({ code: 0 })), delete: vi.fn(async () => ({ code: 0 })) };
  const user = { id: 1, name: '合成管理员', role: 'super_admin' };
  return { api, useAuth: () => ({ api, user, isAdmin: true, role: user.role }) };
});
import KpiPage from './KpiPage';

beforeEach(() => {
  invalidateSharedRequests();   // 部门列表走共享缓存（15s），用例之间要清掉
  state.calls.length = 0;
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
});
afterEach(() => { Modal.destroyAll(); cleanup(); });

test('挂载不崩：拉 /kpis 并渲染指标行', async () => {
  render(<MemoryRouter initialEntries={['/kpis']}><KpiPage /></MemoryRouter>);
  expect(await screen.findAllByText(/GMV/)).not.toHaveLength(0);
  expect(state.calls).toContain('/kpis');
}, 30000);

test('主路径：新增指标弹层打开；填了一半点 × 先问「放弃未保存的修改？」', async () => {
  const confirm = vi.spyOn(Modal, 'confirm');
  render(<MemoryRouter initialEntries={['/kpis']}><KpiPage /></MemoryRouter>);
  await screen.findAllByText(/GMV/);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /新增指标/ })); });
  const dialog = await screen.findByRole('dialog');
  expect(dialog.textContent).toContain('新增指标');
  const input = dialog.querySelector('input#indicator_name, input[id$="indicator_name"]');
  expect(input).toBeTruthy();
  await act(async () => { fireEvent.change(input, { target: { value: '写了一半的指标' } }); });
  await act(async () => { fireEvent.click(dialog.closest('.ant-modal-wrap').querySelector('.ant-modal-close')); });
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: '放弃未保存的修改？' })));
  confirm.mockRestore();
}, 30000);
