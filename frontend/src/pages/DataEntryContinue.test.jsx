import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Modal } from 'antd';
import dayjs from 'dayjs';
import quarterOfYear from 'dayjs/plugin/quarterOfYear';
import { pendingUnsaved } from '../utils/unsavedGuard';
import DataEntryPage from './DataEntryPage';

dayjs.extend(quarterOfYear);
const post = vi.hoisted(() => vi.fn());
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 1, role: 'super_admin' } }),
  api: { post, get: async () => ({ code: 0, data: [{ id: 1, name: '合成部门' }] }) },
}));
beforeEach(() => {
  window.matchMedia = vi.fn(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  post.mockReset();
});
afterEach(() => { Modal.destroyAll(); cleanup(); vi.restoreAllMocks(); });

test('保存并继续提交中锁定字段，成功后沿用部门和单位，清空业务输入并重新聚焦', async () => {
  let finish;
  post.mockImplementation(() => new Promise(done => { finish = done; }));
  const { container } = render(<MemoryRouter><DataEntryPage /></MemoryRouter>);
  const input = key => container.querySelector(`#kpi_${key}`);
  fireEvent.mouseDown(container.querySelector('form .ant-select-selector'));
  fireEvent.click(await screen.findByTitle('合成部门'));
  for (const [field, value] of Object.entries({ indicator_name: '收入', target: '500', actual: '0', unit: '元' })) {
    fireEvent.change(input(field), { target: { value } });
  }
  expect(pendingUnsaved()).toContain('核心指标');
  fireEvent.click(screen.getByText('保存并继续'));
  await waitFor(() => expect(input('indicator_name').disabled).toBe(true));
  expect(post).toHaveBeenCalledTimes(1);
  await act(async () => finish({ code: 0 }));
  await waitFor(() => expect(document.activeElement).toBe(input('indicator_name')));
  expect(input('target').value).toBe('');
  expect(input('actual').value).toBe('');
  expect(input('unit').value).toBe('元');
  expect(container.querySelector('form').textContent).toContain('合成部门');
  expect(pendingUnsaved()).toBeNull();
});

test('模块切换先确认，取消后保留内容，确认后原表单仍受保护', async () => {
  let options;
  vi.spyOn(Modal, 'confirm').mockImplementation(next => { options = next; });
  const { container } = render(<MemoryRouter><DataEntryPage /></MemoryRouter>);
  fireEvent.change(container.querySelector('#kpi_indicator_name'), { target: { value: '未提交' } });
  const switchTab = () => fireEvent.click(container.querySelectorAll('.entry-rail button')[2]);
  switchTab();
  await act(async () => options.onCancel());
  expect(container.querySelector('#kpi_indicator_name').value).toBe('未提交');
  switchTab();
  await act(async () => options.onOk());
  fireEvent.change(container.querySelector('#performance_business_type'), { target: { value: '合成业务' } });
  expect(pendingUnsaved()).toContain('核心指标、业务线业绩');
  const evt = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(evt);
  expect(evt.defaultPrevented).toBe(true);
});
