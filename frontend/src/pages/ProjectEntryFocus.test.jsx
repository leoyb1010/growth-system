import React from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import dayjs from 'dayjs';
import isoWeek from 'dayjs/plugin/isoWeek';
import quarterOfYear from 'dayjs/plugin/quarterOfYear';
import ProjectPage from './ProjectPage';
import useAIContext from '../hooks/useAIContext';

dayjs.extend(isoWeek);
dayjs.extend(quarterOfYear);
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../hooks/useAuth', () => ({ api, useAuth: () => ({ user: { id: 1, name: '甲', role: 'super_admin' } }) }));
vi.mock('../components/ui/ProjectDetailModal', () => ({
  default: ({ open, record, onClose, onEdit }) => open && <aside data-testid="detail">
    {record.name}<button onClick={onClose}>关闭详情</button><button onClick={() => onEdit(record)}>编辑此项</button>
  </aside>,
}));
vi.mock('../components/ui/SurfaceModal', () => ({
  default: ({ open, onOk, children }) => open && <section data-testid="editor">{children}<button onClick={onOk}>提交表单</button></section>,
}));
const record = (year, quarter) => ({
  id: 12, year, quarter, dept_id: 1, name: `项目${year}${quarter}`, owner_user_id: 1, owner_name: '甲',
  type: '渠道合作', management_mode: 'continuous', status: '进行中',
  cycle_goal: { metric_name: '金额', target_value: 400000, actual_value: 183285, unit: '元' },
});
const draftKey = '1:growth_project_draft';
function Harness() {
  const navigate = useNavigate();
  const location = useLocation();
  const { contextLabel } = useAIContext();
  return <>
    <output data-testid="location">{location.search}</output>
    <output data-testid="context">{contextLabel}</output>
    <button onClick={() => navigate('/projects?focus=12&year=2025&quarter=Q2')}>跨季搜索</button>
    <button onClick={() => navigate('/projects?entry=new')}>顶栏新增</button>
    <ProjectPage />
  </>;
}
const mount = () => render(<MemoryRouter initialEntries={['/projects?year=2026&quarter=Q4']}><Harness /></MemoryRouter>);
beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  api.get.mockImplementation(async url => {
    if (url === '/departments') return { code: 0, data: [{ id: 1, name: '部门' }] };
    if (url === '/users/options') return { code: 0, data: [{ id: 1, name: '甲' }] };
    return { code: 0, data: url === '/projects' ? [record(2026, 'Q4')] : [] };
  });
  api.put.mockResolvedValue({ code: 0 });
  api.post.mockResolvedValue({ code: 0 });
});
afterEach(() => { cleanup(); localStorage.removeItem(draftKey); vi.clearAllMocks(); });

test('跨季度同 ID 项目不可使用旧数据，打开详情后仍能按项目提问', async () => {
  mount();
  await screen.findByText('183,285 / 400,000 元');
  let finish;
  api.get.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  fireEvent.click(screen.getByText('跨季搜索'));
  await waitFor(() => expect(api.get).toHaveBeenCalledWith('/projects', { params: expect.objectContaining({ year: 2025, quarter: 'Q2' }) }));
  expect(screen.getByTestId('location').textContent).toContain('focus=12');
  expect(screen.queryByTestId('detail')).toBeNull();
  await act(async () => finish({ code: 0, data: [record(2025, 'Q2')] }));
  expect(screen.getByTestId('detail').textContent).toContain('项目2025Q2');
  expect(screen.getByTestId('location').textContent).not.toContain('focus');
  expect(screen.getByTestId('context').textContent).toBe('重点工作 · 项目 #12 · 2025 Q2');
  fireEvent.click(screen.getByText('关闭详情'));
  expect(screen.getByTestId('context').textContent).toBe('重点工作');
});

test('保存已有项目不删除新增草稿，顶栏入口恢复草稿，新增成功才清除', async () => {
  const draft = JSON.stringify({ ...record(2026, 'Q4'), name: '草稿项目' });
  localStorage.setItem(draftKey, draft);
  mount();
  fireEvent.click(await screen.findByText('项目2026Q4'));
  fireEvent.click(screen.getByText('编辑此项'));
  fireEvent.click(screen.getByText('提交表单'));
  await waitFor(() => expect(api.put).toHaveBeenCalledOnce());
  expect(localStorage.getItem(draftKey)).toBe(draft);
  fireEvent.click(screen.getByText('顶栏新增'));
  await screen.findByDisplayValue('草稿项目');
  fireEvent.click(screen.getByText('提交表单'));
  await waitFor(() => expect(api.post).toHaveBeenCalledOnce());
  expect(localStorage.getItem(draftKey)).toBeNull();
});
