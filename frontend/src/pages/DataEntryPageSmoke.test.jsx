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

/** 页面冒烟（2026-10-17 M12）：数据录入挂载不崩 + 主路径「核心指标填齐 → 提交 → POST /kpis」。 */
const state = vi.hoisted(() => ({ calls: [], posts: [] }));
vi.mock('../hooks/useAuth', () => {
  const route = async (url) => {
    state.calls.push(url);
    if (url === '/departments') return { code: 0, data: [{ id: 1, name: '拓展组' }] };
    return { code: 0, data: [] };
  };
  const api = {
    get: vi.fn(route),
    post: vi.fn(async (url, body) => { state.posts.push({ url, body }); return { code: 0, data: {} }; }),
    put: vi.fn(async () => ({ code: 0 })), delete: vi.fn(async () => ({ code: 0 })),
  };
  const user = { id: 1, name: '合成管理员', role: 'super_admin' };
  return { api, useAuth: () => ({ api, user, isAdmin: true, role: user.role }) };
});
import DataEntryPage from './DataEntryPage';

beforeEach(() => {
  invalidateSharedRequests();   // 部门列表走共享缓存（15s），用例之间要清掉
  state.calls.length = 0; state.posts.length = 0;
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
});
afterEach(() => { Modal.destroyAll(); cleanup(); });

test('挂载不崩：五个模块导轨都在，默认停在核心指标', async () => {
  render(<MemoryRouter initialEntries={['/data-entry']}><DataEntryPage /></MemoryRouter>);
  for (const t of ['核心指标', '重点工作', '业务线业绩', '月度工作', '季度成果']) expect(screen.getAllByText(t).length).toBeGreaterThan(0);
  await waitFor(() => expect(state.calls).toContain('/departments'));
}, 30000);

test('主路径：核心指标填齐后提交，POST /kpis 带上填的值', async () => {
  const { container } = render(<MemoryRouter initialEntries={['/data-entry']}><DataEntryPage /></MemoryRouter>);
  await waitFor(() => expect(state.calls).toContain('/departments'));
  const form = container.querySelector('form');
  // 部门：antd Select 用 mouseDown 打开，再点选项
  const deptItem = [...form.querySelectorAll('.ant-form-item')].find((el) => el.textContent.includes('部门'));
  await act(async () => { fireEvent.mouseDown(deptItem.querySelector('.ant-select-selector')); });
  await act(async () => { fireEvent.click(await screen.findByTitle('拓展组')); });
  const byId = (suffix) => form.querySelector(`input[id$="${suffix}"]`);
  await act(async () => {
    fireEvent.change(byId('indicator_name'), { target: { value: '合成指标' } });
    fireEvent.change(byId('target'), { target: { value: '100' } });
    fireEvent.change(byId('actual'), { target: { value: '40' } });
  });
  await act(async () => { fireEvent.click(form.querySelector('button[type="submit"]')); });
  await waitFor(() => expect(state.posts).toHaveLength(1));
  expect(state.posts[0].url).toBe('/kpis');
  expect(state.posts[0].body).toEqual(expect.objectContaining({ dept_id: 1, indicator_name: '合成指标', target: 100, actual: 40, unit: '万元' }));
}, 30000);
