import React from 'react';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { test, expect, vi, afterEach } from 'vitest';
const state = vi.hoisted(() => ({ getProducts: vi.fn(), channelImportMetrics: vi.fn(), uploadResult: undefined }));
vi.mock('../../services/cpsService', () => ({ cpsApi: state }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => ({ user: { cps_channel_id: 5 } }) }));
vi.mock('../ui/LedgerIcon', () => ({ default: () => null }));
vi.mock('./MoneyInput', () => ({ default: () => <input /> }));
vi.mock('antd', () => {
  const Wrapper = ({ children }) => <div>{children}</div>;
  const Form = Object.assign(Wrapper, { Item: ({ children, label }) => <label>{label}{children}</label>, useForm: () => [{}] });
  const Select = Object.assign(({ children }) => <select aria-label="产品">{children}</select>, { Option: ({ children, value }) => <option value={value}>{children}</option> });
  return { Form, Select, InputNumber: () => <input />, DatePicker: () => null, Card: Wrapper, Space: Wrapper,
    Typography: { Title: Wrapper }, Button: ({ children }) => <button>{children}</button>,
    message: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
    Upload: ({ children, beforeUpload }) => <div onClick={async () => { state.uploadResult = await beforeUpload(new File(['test'], 'test.csv')); }}>{children}</div> };
});
import CpsChannelEntryTab from './CpsChannelEntryTab';
afterEach(() => { cleanup(); vi.clearAllMocks(); state.uploadResult = undefined; });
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
test('failed imports also stop the Upload component default request', async () => {
  state.getProducts.mockResolvedValue({ code: 0, data: [] });
  state.channelImportMetrics.mockRejectedValue(new Error('offline'));
  render(<CpsChannelEntryTab />);
  fireEvent.click(screen.getByText('Excel 批量导入'));
  await waitFor(() => expect(state.uploadResult).toBe(false));
  expect(state.channelImportMetrics).toHaveBeenCalledTimes(1);
});
