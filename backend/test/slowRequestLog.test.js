/**
 * 慢请求日志：超阈值才记、单行 JSON、不含查询串 / 路径参数 / PII，阈值可配可关。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { createSlowRequestLogger, __private } = require('../src/middleware/slowRequestLog');

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function get(server, urlPath) {
  return new Promise((resolve, reject) => {
    const { port } = server.address();
    http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
}

function buildApp(lines, threshold) {
  const app = express();
  app.use(createSlowRequestLogger({ threshold, log: (l) => lines.push(l) }));
  app.use((req, res, next) => { req.user = { id: 42, username: 'zhangsan', email: 'z@example.com' }; next(); });
  const router = express.Router();
  router.get('/projects/:id', (req, res) => setTimeout(() => res.status(200).json({ ok: 1 }), 40));
  router.get('/fast', (req, res) => res.json({ ok: 1 }));
  app.use('/api', router);
  app.use((req, res) => setTimeout(() => res.status(404).end(), 40));
  return app;
}

test('超阈值：一行 JSON，路由模板、无查询串、无 PII', async () => {
  const lines = [];
  const server = await listen(buildApp(lines, 20));
  try {
    const status = await get(server, '/api/projects/123?token=SECRET&q=%E5%BC%A0%E4%B8%89');
    assert.equal(status, 200);
    await new Promise((r) => setImmediate(r));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^\[slow-request\] \{.*\}$/);
    const entry = JSON.parse(lines[0].replace('[slow-request] ', ''));
    assert.equal(entry.method, 'GET');
    assert.equal(entry.path, '/api/projects/:id', '用路由模板，不记路径参数');
    assert.equal(entry.status, 200);
    assert.ok(entry.ms >= 20);
    assert.equal(entry.user, 42);
    assert.ok(!lines[0].includes('SECRET'));
    assert.ok(!lines[0].includes('token'));
    assert.ok(!lines[0].includes('zhangsan'));
    assert.ok(!lines[0].includes('example.com'));
    assert.ok(!lines[0].includes('123'));
  } finally { server.close(); }
});

test('未命中路由（404 / 静态）退回实际路径但仍去掉查询串', async () => {
  const lines = [];
  const server = await listen(buildApp(lines, 20));
  try {
    assert.equal(await get(server, '/nope/x?token=abc'), 404);
    await new Promise((r) => setImmediate(r));
    const entry = JSON.parse(lines[0].replace('[slow-request] ', ''));
    assert.equal(entry.path, '/nope/x');
    assert.equal(entry.status, 404);
  } finally { server.close(); }
});

test('未超阈值不记；阈值 0 关闭', async () => {
  const lines = [];
  const server = await listen(buildApp(lines, 5000));
  try {
    await get(server, '/api/projects/1');
    await get(server, '/api/fast');
    await new Promise((r) => setImmediate(r));
    assert.equal(lines.length, 0);
  } finally { server.close(); }
  const off = [];
  const server2 = await listen(buildApp(off, 0));
  try {
    await get(server2, '/api/projects/1');
    await new Promise((r) => setImmediate(r));
    assert.equal(off.length, 0);
  } finally { server2.close(); }
});

test('阈值读取：默认 1000，非法值回落默认，可配', () => {
  assert.equal(__private.thresholdMs({}), 1000);
  assert.equal(__private.thresholdMs({ SLOW_REQUEST_MS: '' }), 1000);
  assert.equal(__private.thresholdMs({ SLOW_REQUEST_MS: 'abc' }), 1000);
  assert.equal(__private.thresholdMs({ SLOW_REQUEST_MS: '250' }), 250);
  assert.equal(__private.thresholdMs({ SLOW_REQUEST_MS: '0' }), 0);
});

test('通配路由（SPA 回退）记实际路径而不是 "*"；参数路由记模板', () => {
  assert.equal(__private.routePath({ route: { path: '*' }, baseUrl: '', originalUrl: '/today?x=1' }), '/today');
  assert.equal(__private.routePath({ route: { path: '/projects/:id' }, baseUrl: '/api', originalUrl: '/api/projects/9?t=1' }), '/api/projects/:id');
  assert.equal(__private.routePath({ route: { path: /re/ }, originalUrl: '/x/y#frag' }), '/x/y');
});

test('路径截断且控制字符被 JSON 转义（单行）', () => {
  const p = __private.routePath({ originalUrl: `/a${'b'.repeat(500)}?x=1` });
  assert.equal(p.length, 200);
  const lines = [];
  const mw = createSlowRequestLogger({ threshold: 1, log: (l) => lines.push(l), now: (() => { let t = 0n; return () => (t += 5_000_000n); })() });
  const handlers = {};
  const res = { statusCode: 500, writableFinished: true, once: (ev, fn) => { handlers[ev] = fn; } };
  mw({ method: 'POST', originalUrl: '/evil\nline' }, res, () => {});
  handlers.finish();
  handlers.close();
  assert.equal(lines.length, 1, 'finish + close 只记一次');
  assert.ok(!lines[0].includes('\n'));
});

test('app.js 最先挂载慢请求日志', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/app.js'), 'utf8');
  const mount = src.indexOf("require('./middleware/slowRequestLog').createSlowRequestLogger()");
  assert.ok(mount > 0);
  assert.ok(mount < src.indexOf('app.use(compression())'), '必须在其他中间件之前');
});
