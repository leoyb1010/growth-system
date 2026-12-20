import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { asoApi } from '../../services/asoService';
import AsoDashboardTab from './AsoDashboardTab';
import AsoKeywordsTab from './AsoKeywordsTab';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('../../hooks/useAuth', () => ({ api, useAuth: () => ({ user: { role: 'admin' } }) }));
vi.mock('../../permissions/ability', () => ({ canUser: () => true }));
vi.mock('../../utils/constants', () => ({ notifyFetchError: () => '读取失败' }));
vi.mock('../ui/SurfaceModal', () => ({ default: ({ open, onOk }) => open && <button onClick={onOk}>保存</button> }));
vi.mock('../ui/MetricBand', () => ({ default: ({ items }) => <output data-testid="band">{JSON.stringify(items)}</output> }));
vi.mock('../ui/RankBuckets', () => ({ default: () => null }));
vi.mock('../ui/LedgerIcon', () => ({ default: () => null }));
vi.mock('echarts-for-react/lib/core', () => ({ default: () => null }));
vi.mock('antd', () => {
  const Wrap = ({ children }) => <div>{children}</div>;
  const Select = Object.assign(({ onChange }) => <button onClick={() => onChange(2)}>换产品</button>, { Option: Wrap });
  const DatePicker = Object.assign(() => null, { RangePicker: () => null });
  const form = { setFieldsValue(value) { this.value = value; }, validateFields() { return Promise.resolve(this.value); } };
  const Form = Object.assign(Wrap, { Item: Wrap, useForm: () => [form], useWatch: () => 1 });
  return {
    Select, Form, DatePicker, Col: Wrap, Row: Wrap, Card: Wrap, Spin: Wrap, Space: Wrap, Popconfirm: Wrap,
    Input: Wrap, InputNumber: Wrap, Tag: Wrap, message: { success: vi.fn() },
    Table: ({ columns, dataSource }) => dataSource.map(row =>
      <div key={row.id}>{row.stat_date}{columns.find(c => c.key === 'actions')?.render(null, row)}</div>),
    Button: ({ onClick, children, ...props }) => <button aria-label={props['aria-label']} onClick={onClick}>{children}</button>,
  };
});

const band = key => JSON.parse(screen.getByTestId('band').textContent).find(item => item.key === key);
const count = url => api.get.mock.calls.filter(([path]) => path === url).length;
const ok = data => ({ code: 0, data });
beforeEach(() => {
  vi.clearAllMocks();
  api.post.mockResolvedValue(ok({}));
  api.put.mockResolvedValue(ok({}));
});
afterEach(cleanup);

test('日报导入只刷新一组看板，迟到的旧产品趋势不会污染新产品，缺失不变零', async () => {
  let resolveTrend;
  let n = 10;
  api.get.mockImplementation(async (url, { params } = {}) => {
    if (url === '/aso/products') return ok([]);
    if (params.date) return ok({ selected_date: params.date, current: { has_keyword_data: true, optimized_keywords: n } });
    if (!params.product_ids) return new Promise(done => { resolveTrend = done; });
    return ok({ end_date: params.end_date, trend: [
      { optimized_keywords: 0, total_volume: 90 }, { optimized_keywords: null, total_volume: 70 },
      { optimized_keywords: n, total_volume: 50 },
    ] });
  });
  render(<AsoDashboardTab />);
  fireEvent.click(screen.getByText('换产品'));
  await screen.findByTestId('band');
  await act(async () => resolveTrend(ok({ trend: [{ optimized_keywords: 1 }, { optimized_keywords: 2 }] })));
  expect(band('kw').series).toEqual([0, 10]);
  expect(band('t3').value).toBeNull();
  expect(band('vol').series).toEqual([90, 70, 50]);
  n = 25;
  await act(async () => { await asoApi.importDailyMetrics(new FormData()); });
  await waitFor(() => expect(band('kw').value).toBe(25));
  expect(band('kw').series).toEqual([0, 25]);
  expect(count('/aso/dashboard')).toBe(6);
});

test('编辑后只刷新一次，换产品失败后旧行无法操作，重试使用新筛选', async () => {
  let fail = true;
  api.get.mockImplementation(async (url, { params } = {}) => {
    if (url === '/aso/products') return ok([]);
    if (url === '/aso/keywords') return ok({ rows: [], total: 0, page: 1 });
    if (params.product_ids && fail) return { code: 1 };
    return ok({ total: 1, rows: [{ id: 1, stat_date: params.product_ids ? '2026-05-02' : '2026-05-01', version: 3 }] });
  });
  render(<AsoKeywordsTab />);
  fireEvent.click(await screen.findByLabelText('编辑关键词日报'));
  fireEvent.click(screen.getByText('保存'));
  await waitFor(() => expect(count('/aso/daily-metrics')).toBe(2));
  fireEvent.click(screen.getByText('换产品'));
  await screen.findByRole('alert');
  expect(screen.queryByText('2026-05-01')).toBeNull();
  expect(screen.queryByLabelText('编辑关键词日报')).toBeNull();
  expect(screen.queryByLabelText('删除关键词日报')).toBeNull();
  fail = false;
  fireEvent.click(screen.getByText('重试'));
  await screen.findByText('2026-05-02');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(count('/aso/daily-metrics')).toBe(4);
});
