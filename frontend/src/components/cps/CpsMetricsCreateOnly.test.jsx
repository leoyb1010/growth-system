import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ values: {}, get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { role: 'admin' } }), getAccessToken: () => null, api: state,
}));
vi.mock('../../permissions/ability', () => ({ can: () => true, isCpsChannelUser: () => false }));
vi.mock('../ui/SurfaceModal', () => ({
  default: ({ open, onOk, footer, children }) => open
    ? <div role="dialog">{children}{footer || <button onClick={onOk}>提交编辑</button>}</div> : null,
}));
vi.mock('antd', () => {
  const Box = ({ children }) => <div>{children}</div>;
  const form = {
    resetFields: () => { state.values = {}; },
    setFieldsValue: patch => Object.assign(state.values, patch),
    validateFields: async () => state.values,
  };
  const Form = Object.assign(Box, { useForm: () => [form], Item: ({ children }) => typeof children === 'function' ? null : children });
  const DatePicker = Object.assign(() => null, { RangePicker: ({ value }) => <span>{value?.[0]?.format('YYYY-MM-DD')}</span> });
  const Select = Object.assign(({ placeholder, onChange, value }) => placeholder
    ? <button onClick={() => onChange(5)}>{placeholder}{value}</button> : null, { Option: () => null });
  return {
    Form, DatePicker, Select, Row: Box, Col: Box, Space: Box, Popconfirm: Box, Tag: Box, Modal: Box,
    Input: () => null, InputNumber: () => null, message: { success: vi.fn(), error: vi.fn() },
    Button: ({ children, onClick, disabled, ...props }) =>
      <button aria-label={props['aria-label']} disabled={disabled} onClick={onClick}>{children}</button>,
    Table: ({ dataSource, columns }) => dataSource.map(row =>
      <div key={row.id}>{columns.at(-1).render(null, row)}</div>),
  };
});
import CpsMetricsTab from './CpsMetricsTab';
import { invalidateCpsDict } from '../../services/cpsService';

const existing = { id: 12, stat_date: '2026-01-02', version: 7, channel_id: 2, product_id: 3, new_sign_count: 18 };
const mount = async () => {
  render(<MemoryRouter initialEntries={['/cps?tab=metrics&date=2026-01-02']}><CpsMetricsTab /></MemoryRouter>);
  await screen.findByLabelText('编辑数据');
};
const openForm = () => {
  fireEvent.click(screen.getByText('新增'));
  Object.assign(state.values, { channel_id: 2, product_id: 3, new_sign_count: 80, remark: '新增' });
};
const reads = () => state.get.mock.calls.filter(([url]) => url === '/cps/metrics');
beforeEach(() => {
  invalidateCpsDict();
  state.get.mockReset().mockImplementation(async url => ({
    code: 0, data: url === '/cps/metrics' ? { rows: [existing], total: 1 } : [],
  }));
  state.post.mockReset();
  state.put.mockReset();
});
afterEach(cleanup);

test('新增冲突保留输入，明确选择编辑后使用已有值和版本，成功只刷新一次', async () => {
  state.post.mockRejectedValue({ code: 409, message: '已有日报', existing });
  state.put.mockResolvedValue({ code: 0, data: existing });
  await mount();
  openForm();
  fireEvent.click(screen.getByText('保存'));
  await screen.findByText('查看并编辑已有记录');
  expect(state.post).toHaveBeenCalledWith('/cps/metrics', expect.objectContaining({ create_only: true, new_sign_count: 80 }));
  expect(state.values.new_sign_count).toBe(80);
  expect(state.put).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('查看并编辑已有记录'));
  expect(state.values.new_sign_count).toBe(18);
  fireEvent.click(screen.getByText('提交编辑'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(state.put).toHaveBeenCalledWith('/cps/metrics/12', expect.objectContaining({ version: 7, new_sign_count: 18 }));
  expect(reads()).toHaveLength(2);
});

test('保存并继续只保留日期和渠道，使用服务事件刷新一次', async () => {
  state.post.mockResolvedValue({ code: 0, data: existing });
  await mount();
  openForm();
  const date = state.values.stat_date;
  fireEvent.click(screen.getByText('保存并继续'));
  await waitFor(() => expect(state.values).toEqual({ stat_date: date, channel_id: 2 }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(reads()).toHaveLength(2);
});

test('筛选失败隐藏旧行，保留筛选回显，重试查询新范围', async () => {
  await mount();
  state.get.mockRejectedValueOnce({ code: 500 });
  fireEvent.click(screen.getByText('产品'));
  await screen.findByRole('alert');
  expect(screen.getByText('产品5')).toBeTruthy();
  expect(screen.getByText('2026-01-02')).toBeTruthy();
  expect(screen.queryByLabelText('编辑数据')).toBeNull();
  expect(screen.queryByLabelText('删除这条数据')).toBeNull();
  fireEvent.click(screen.getByText('重试'));
  await screen.findByLabelText('编辑数据');
  expect(reads().at(-1)[1].params).toMatchObject({ product_ids: 5, start_date: '2026-01-02' });
});
