import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { test, expect, vi, afterEach } from 'vitest';
const state = vi.hoisted(() => ({ getProducts: vi.fn(), channelImportMetrics: vi.fn(), channelEntry: vi.fn(), uploadResult: undefined, form: null }));
vi.mock('../../services/cpsService', () => ({ cpsApi: state }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: { cps_channel_id: 5 } }) }));
vi.mock('../ui/LedgerIcon', () => ({ default: () => null }));
vi.mock('./MoneyInput', () => ({ default: () => <input /> }));
vi.mock('antd', () => {
  const Wrapper = ({ children }) => <div>{children}</div>;
  const form = {
    values: {},
    lastReset: null,
    lastDate: null,
    resetFields: (fields) => {
      form.lastReset = fields;
      for (const f of fields || []) delete form.values[f];
    },
    setFieldValue: (k, v) => { form.lastDate = [k, v]; },
    validateFields: async () => ({ ...form.values }),
  };
  state.form = form;
  const Form = Object.assign(Wrapper, { Item: ({ children, label }) => <label>{label}{children}</label>, useForm: () => [form] });
  const Select = Object.assign(({ children }) => <select aria-label="产品">{children}</select>, { Option: ({ children, value }) => <option value={value}>{children}</option> });
  return { Form, Select, InputNumber: () => <input />, DatePicker: () => null, Card: Wrapper, Space: Wrapper,
    Typography: { Title: Wrapper }, Button: ({ children, onClick, loading }) => <button disabled={!!loading} onClick={onClick}>{children}</button>,
    message: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
    Upload: ({ children, beforeUpload }) => <div onClick={async () => { state.uploadResult = await beforeUpload(new File(['test'], 'test.csv')); }}>{children}</div> };
});
import { message } from 'antd';
import CpsChannelEntryTab from './CpsChannelEntryTab';
afterEach(() => { cleanup(); vi.clearAllMocks(); state.uploadResult = undefined; state.form.values = {}; state.form.lastReset = null; state.form.lastDate = null; });
test('successful file import refreshes new SKUs and stops the Upload component from posting the file a second time', async () => {
  state.getProducts.mockResolvedValueOnce({ code: 0, data: [{ id: 1, name: '旧产品', unit_price: 10 }] })
    .mockResolvedValueOnce({ code: 0, data: [{ id: 1, name: '旧产品', unit_price: 10 }, { id: 2, name: '新 SKU', unit_price: 20 }] });
  state.channelImportMetrics.mockResolvedValue({ code: 0, data: { success: 1, total: 1, created_products: [{ id: 2, name: '新 SKU' }] } });
  render(<CpsChannelEntryTab />);
  await screen.findByRole('option', { name: /旧产品/ });
  fireEvent.click(screen.getByText('Excel 批量导入'));
  await screen.findByRole('option', { name: /新 SKU/ });
  await waitFor(() => expect(state.uploadResult).toBe(false));
  expect(state.channelImportMetrics).toHaveBeenCalledTimes(1);
  expect(state.getProducts).toHaveBeenCalledTimes(2);
});
test('successful entry clears only the quantity fields so the next date starts from blank numbers', async () => {
  state.getProducts.mockResolvedValue({ code: 0, data: [{ id: 1, name: '产品A', unit_price: 10 }] });
  state.channelEntry.mockResolvedValue({ code: 0, data: { effective_count: 2, effective_amount: 20 } });
  render(<CpsChannelEntryTab />);
  Object.assign(state.form.values, {
    stat_date: { format: () => '2026-12-18' }, product_id: 1, unit_price: 10,
    new_sign_count: 2, renewal_count: 3, complaint_count: 1,
  });
  fireEvent.click(screen.getByText('提交数据'));
  await waitFor(() => expect(state.channelEntry).toHaveBeenCalledTimes(1));
  expect(state.channelEntry).toHaveBeenCalledWith(expect.objectContaining({ create_only: true, new_sign_count: 2 }));
  await waitFor(() => expect(state.form.lastReset).toEqual([
    'new_sign_count', 'new_terminate_count', 'new_refund_count',
    'renewal_count', 'renewal_refund_count', 'after_sale_refund_count', 'complaint_count',
  ]));
  // 日期/产品/单价没有被清掉
  expect(state.form.lastReset).not.toContain('stat_date');
  expect(state.form.lastReset).not.toContain('product_id');
  expect(state.form.lastReset).not.toContain('unit_price');
  expect(state.form.lastDate?.[0]).toBe('stat_date');
});

test('409 duplicate shows the server-side existing record instead of a generic error and keeps the typed numbers', async () => {
  state.getProducts.mockResolvedValue({ code: 0, data: [{ id: 1, name: '产品A', unit_price: 10 }] });
  state.channelEntry.mockRejectedValue({
    code: 409, __status: 409,
    message: '该日期、渠道和产品已有日报，本次未覆盖原记录。',
    existing: { id: 7, stat_date: '2026-12-18', version: 2, new_sign_count: 5, renewal_count: 1, complaint_count: 0 },
  });
  render(<CpsChannelEntryTab />);
  Object.assign(state.form.values, { stat_date: { format: () => '2026-12-18' }, product_id: 1, new_sign_count: 9 });
  fireEvent.click(screen.getByText('提交数据'));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('该日期、渠道和产品已有日报，本次未覆盖原记录。');
  expect(alert.textContent).toContain('原记录（2026-12-18）：新签 5 · 续费 1 · 客诉 0');
  expect(alert.textContent).toContain('联系管理员');
  expect(message.error).not.toHaveBeenCalled();
  expect(state.form.lastReset).toBeNull();
  expect(state.form.values.new_sign_count).toBe(9);
});

test('failed imports also stop the Upload component default request', async () => {
  state.getProducts.mockResolvedValue({ code: 0, data: [] });
  state.channelImportMetrics.mockRejectedValue(new Error('offline'));
  render(<CpsChannelEntryTab />);
  fireEvent.click(screen.getByText('Excel 批量导入'));
  await waitFor(() => expect(state.uploadResult).toBe(false));
  expect(state.channelImportMetrics).toHaveBeenCalledTimes(1);
});
