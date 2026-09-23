import { beforeEach, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({ token: 'tokA', get: null, post: null, put: null }));
vi.mock('../hooks/useAuth', () => ({
  getAccessToken: () => h.token,
  api: { get: (...a) => h.get(...a), post: (...a) => h.post(...a), put: (...a) => h.put(...a), delete: vi.fn() },
}));

import { cpsApi, invalidateCpsDict } from './cpsService';

beforeEach(() => {
  invalidateCpsDict();
  h.token = 'tokA';
  h.get = vi.fn((url) => Promise.resolve({ code: 0, data: [{ id: 1, url }] }));
  h.post = vi.fn(() => Promise.resolve({ code: 0, data: { id: 9 } }));
  h.put = vi.fn(() => Promise.resolve({ code: 0, data: { id: 1 } }));
});

test('同时 / 30 秒内多次取字典：只发一次', async () => {
  const [a, b] = await Promise.all([cpsApi.getChannels(), cpsApi.getChannels()]);
  await cpsApi.getChannels();
  expect(h.get).toHaveBeenCalledTimes(1);
  expect(a).toBe(b);
  await cpsApi.getProducts();
  expect(h.get).toHaveBeenCalledTimes(2);
});

test('新增 / 修改渠道或产品成功后立即作废', async () => {
  await cpsApi.getChannels();
  await cpsApi.updateChannel(1, { name: 'x' });
  await cpsApi.getChannels();
  expect(h.get).toHaveBeenCalledTimes(2);
  await cpsApi.createProduct({ name: 'p' });
  await cpsApi.getChannels();
  expect(h.get).toHaveBeenCalledTimes(3);
});

test('修改失败不作废（字典没变）', async () => {
  await cpsApi.getChannels();
  h.put = vi.fn(() => Promise.resolve({ code: 1, message: 'no' }));
  await cpsApi.updateChannel(1, { name: 'x' });
  await cpsApi.getChannels();
  expect(h.get).toHaveBeenCalledTimes(1);
});

test('换了账号（令牌变了）不复用上一位的字典', async () => {
  await cpsApi.getChannels();
  h.token = 'tokB';
  await cpsApi.getChannels();
  expect(h.get).toHaveBeenCalledTimes(2);
});

test('失败与业务错误不缓存', async () => {
  h.get = vi.fn(() => Promise.reject(new Error('down')));
  await expect(cpsApi.getChannels()).rejects.toThrow('down');
  h.get = vi.fn(() => Promise.resolve({ code: 403, data: null }));
  await cpsApi.getChannels();
  h.get = vi.fn(() => Promise.resolve({ code: 0, data: [] }));
  await cpsApi.getChannels();
  expect(h.get).toHaveBeenCalledTimes(1);
});

test('过期后重取', async () => {
  vi.useFakeTimers();
  try {
    await cpsApi.getChannels();
    vi.setSystemTime(Date.now() + 31 * 1000);
    await cpsApi.getChannels();
    expect(h.get).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});
