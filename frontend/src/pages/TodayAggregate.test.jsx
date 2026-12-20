import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useAuth', () => ({ api: { get }, useAuth: () => ({ user: { role: 'admin' } }) }));
vi.mock('../components/DepartmentSelect', () => ({ useDepartments: () => ({ departments: [] }) }));
vi.mock('../components/ui/TodayUpdateDrawer', () => ({ default: () => null }));
vi.mock('../components/ui/ProjectDetailModal', () => ({ default: () => null }));
vi.mock('../components/ui/PageHeader', () => ({ default: ({ extra }) => <header>{extra}</header> }));
vi.mock('../components/ui/MoreMenu', () => ({
  default: ({ items }) => <button onClick={items[0].onClick}>主动刷新</button>,
}));
vi.mock('../permissions/ability', () => ({ canUser: () => true }));
vi.mock('../utils/constants', () => ({ projectBarTone: () => 'accent', STATUS_COLORS: {}, notifyFetchError: () => '网络故障' }));
import TodayPage from './TodayPage';

afterEach(cleanup);
test('已更新集合优先于时间轴，接受空集合，忽略迟到响应，失败时不作完成断言', async () => {
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const projects = [{ id: 8, owner_name: '负责人', name: '项目甲', status: '进行中' }];
  const pending = [];
  get.mockImplementation(url => url === '/projects'
    ? Promise.resolve({ code: 0, data: projects }) : new Promise(resolve => pending.push(resolve)));
  render(<MemoryRouter><TodayPage /></MemoryRouter>);
  await act(async () => pending[0]({ code: 0, data: [], updated_project_ids: [8] }));
  expect(screen.getByText('今天都已更新')).toBeTruthy();
  const refresh = () => fireEvent.click(screen.getByText('主动刷新'));
  refresh();
  refresh();
  await act(async () => pending[2]({ code: 0, data: [{ table_name: 'projects', record_id: 8 }], updated_project_ids: [] }));
  await act(async () => pending[1]({ code: 0, data: [], updated_project_ids: [8] }));
  expect(screen.getByLabelText('更新「项目甲」')).toBeTruthy();
  refresh();
  await act(async () => pending[3]({ code: 0, data: [], updated_project_ids: [8] }));
  refresh();
  await act(async () => pending[4]({ code: 500 }));
  expect(screen.queryByText('今天都已更新')).toBeNull();
  expect(screen.getByText('重试')).toBeTruthy();
});
