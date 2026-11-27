import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

const apiGet = vi.fn();
vi.mock('../hooks/useAuth', () => ({
  api: { get: (...a) => apiGet(...a), delete: vi.fn() },
  useAuth: () => ({ user: { id: 1, role: 'admin', permissions: ['project.quick_update', 'project.update'] } }),
}));
vi.mock('../components/DepartmentSelect', () => ({
  useDepartments: () => ({ departments: [{ id: 10, name: '拓展组' }] }),
}));
vi.mock('../components/ui/PageHeader', () => ({
  default: ({ title, extra }) => <header><h1>{title}</h1>{extra}</header>,
}));
vi.mock('../components/ui/TodayUpdateDrawer', () => ({ default: () => null }));
vi.mock('../components/ui/ProjectDetailModal', () => ({ default: () => null }));
vi.mock('../components/ui/MoreMenu', () => ({ default: () => null }));
vi.mock('../components/ui/PageSkeleton', () => ({ default: () => <div>loading</div> }));
vi.mock('../components/EmptyState', () => ({
  default: ({ title, extra }) => <div><div>{title}</div>{extra}</div>,
}));
vi.mock('../permissions/ability', () => ({ canUser: () => true }));
vi.mock('../utils/constants', () => ({
  projectBarTone: () => 'accent',
  STATUS_COLORS: { 正常: { dot: 'var(--up)' }, 风险: { dot: 'var(--down)' } },
  notifyFetchError: () => '加载失败',
}));

import TodayPage from './TodayPage';

const PROJECTS = [
  {
    id: 1, dept_id: 10, name: '深圳指尖渠道恢复', owner_name: '袁博', type: '渠道合作',
    status: '风险', is_risk: true, progress: 40, weekly_progress: '对接新商务方案', next_action: '周五复核签约',
    updated_at: '2026-11-26T10:00:00Z',
  },
  {
    id: 2, dept_id: 10, name: 'Q4 会员续费优化', owner_name: '林晨', type: '产品迭代',
    status: '正常', is_risk: false, progress: 80, weekly_progress: 'AB 实验全量上线', next_action: '观察 7 日留存',
    updated_at: '2026-11-27T08:00:00Z',
  },
];

beforeEach(() => {
  apiGet.mockImplementation((url) => {
    if (url === '/dashboard/today-changes') return Promise.resolve({ code: 0, data: [] });
    if (url === '/projects') return Promise.resolve({ code: 0, data: PROJECTS });
    return Promise.resolve({ code: 0, data: [] });
  });
});
afterEach(() => { cleanup(); apiGet.mockReset(); });

test('IME 组合输入期间不中途过滤，上屏后按关键词匹配项目/负责人/进展，并可一键清除筛选', async () => {
  render(<MemoryRouter><TodayPage /></MemoryRouter>);
  await waitFor(() => expect(screen.getByText('深圳指尖渠道恢复')).toBeTruthy());
  expect(screen.getByText('Q4 会员续费优化')).toBeTruthy();

  const input = screen.getByLabelText('搜索今日项目');

  // 模拟中文输入法组合阶段：不触发过滤
  fireEvent.compositionStart(input);
  fireEvent.change(input, { target: { value: 'zhijian' } });
  expect(screen.getByText('深圳指尖渠道恢复')).toBeTruthy();
  expect(screen.getByText('Q4 会员续费优化')).toBeTruthy();

  // 组合结束上屏：命中「深圳指尖渠道恢复」
  fireEvent.compositionEnd(input, { target: { value: '指尖' } });
  expect(screen.getByText('深圳指尖渠道恢复')).toBeTruthy();
  expect(screen.queryByText('Q4 会员续费优化')).toBeNull();
  expect(screen.getByTestId('today-filter-bar').textContent).toContain('1 / 2');

  // 支持不区分大小写匹配 weekly_progress（AB 实验）
  fireEvent.change(input, { target: { value: 'ab 实验' } });
  expect(screen.queryByText('深圳指尖渠道恢复')).toBeNull();
  expect(screen.getByText('Q4 会员续费优化')).toBeTruthy();

  // 一键清除筛选恢复全部项目
  fireEvent.click(screen.getByText('清除筛选'));
  expect(screen.getByText('深圳指尖渠道恢复')).toBeTruthy();
  expect(screen.getByText('Q4 会员续费优化')).toBeTruthy();
  expect(screen.queryByTestId('today-filter-bar')).toBeNull();
});
