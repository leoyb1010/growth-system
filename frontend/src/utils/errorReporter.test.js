import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const auth = vi.hoisted(() => ({ token: 'tk' }));
vi.mock('../hooks/useAuth', () => ({ getAccessToken: () => auth.token }));

import { reportClientError, __private } from './errorReporter';

let calls;
beforeEach(() => {
  __private.reset();
  auth.token = 'tk';
  calls = [];
  global.fetch = vi.fn((url, opts) => { calls.push({ url, opts, body: JSON.parse(opts.body) }); return Promise.resolve({ ok: true }); });
});
afterEach(() => { vi.restoreAllMocks(); });

test('上报：带登录态、keepalive、路径与版本', () => {
  expect(reportClientError('unhandledrejection', new Error('boom'))).toBe(true);
  expect(calls).toHaveLength(1);
  expect(calls[0].url).toBe('/api/client-errors');
  expect(calls[0].opts.keepalive).toBe(true);
  expect(calls[0].opts.headers.Authorization).toBe('Bearer tk');
  expect(calls[0].body).toMatchObject({ kind: 'unhandledrejection', message: 'boom' });
  expect(typeof calls[0].body.version).toBe('string');
});

test('同一条 60 秒内只报一次；每页最多 5 条', () => {
  reportClientError('error', new Error('same'));
  reportClientError('error', new Error('same'));
  expect(calls).toHaveLength(1);
  for (let i = 0; i < 10; i++) reportClientError('error', new Error(`e${i}`));
  expect(calls).toHaveLength(__private.MAX_PER_PAGE);
});

test('噪音不报：取消 / 断网 / 超时 / 分包失败 / ResizeObserver / 跨域 Script error', () => {
  for (const m of ['canceled', 'Network Error', 'timeout of 15000ms exceeded', 'Failed to fetch dynamically imported module: /assets/x.js',
    'ResizeObserver loop completed with undelivered notifications.', 'Script error.']) {
    expect(reportClientError('error', new Error(m))).toBe(false);
  }
  expect(calls).toHaveLength(0);
});

test('没登录不报；空错误不报；fetch 抛错也不外溢', () => {
  auth.token = null;
  expect(reportClientError('error', new Error('x'))).toBe(false);
  auth.token = 'tk';
  expect(reportClientError('error', null)).toBe(false);
  global.fetch = vi.fn(() => { throw new Error('fetch down'); });
  expect(() => reportClientError('error', new Error('y'))).not.toThrow();
});

test('非 Error 的 reason（字符串 / 对象）也能取到文字', () => {
  reportClientError('unhandledrejection', 'plain string');
  reportClientError('unhandledrejection', { message: 'obj message' });
  expect(calls.map((c) => c.body.message)).toEqual(['plain string', 'obj message']);
});

test('接口层失败不报：拦截器改写成中文的超时 / 断网，以及带 __kind / __status 的错误对象', () => {
  expect(reportClientError('unhandledrejection', { message: '请求超时', __kind: 'timeout' })).toBe(false);
  expect(reportClientError('unhandledrejection', { message: '连不上服务器', __kind: 'offline' })).toBe(false);
  expect(reportClientError('unhandledrejection', { message: '数据已被他人修改', __status: 409 })).toBe(false);
  expect(reportClientError('unhandledrejection', new Error('请求超时'))).toBe(false);
  expect(calls).toHaveLength(0);
});

test('浏览器扩展抛的错不上报；我方堆栈在前的照常上报', () => {
  const ext = new Error('ext boom');
  ext.stack = 'TypeError: ext boom\n    at e (chrome-extension://abcdef/content.js:1:99)';
  expect(reportClientError('error', ext)).toBe(false);
  expect(reportClientError('error', 'x', { stack: 'moz-extension://1234/inject.js:3:7' })).toBe(false);
  expect(reportClientError('error', 'y', { stack: 'safari-web-extension://ABC/script.js:1:1' })).toBe(false);
  expect(calls).toHaveLength(0);
  const ours = new Error('ours');
  ours.stack = 'Error: ours\n    at r (http://localhost/assets/index.js:1:2)\n    at h (chrome-extension://abc/hook.js:1:1)';
  expect(reportClientError('error', ours)).toBe(true);
  expect(calls).toHaveLength(1);
});
