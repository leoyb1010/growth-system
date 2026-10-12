/**
 * 前端错误上报（2026-09-23 v1.101.0）：必须登录；按人限流；字段截断；单行 JSON 输出（堵日志注入）
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { report } = require('../src/controllers/clientErrorController');

function run(body, user = { id: 7, role: 'dept_staff' }) {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => lines.push(a.join(' '));
  let status = null;
  const res = { status(c) { status = c; return this; }, end() { return this; } };
  try { report({ body, user }, res); } finally { console.warn = orig; }
  return { lines, status };
}

test('正常上报：204，单行 JSON，带用户与角色', () => {
  const { lines, status } = run({ kind: 'unhandledrejection', message: 'boom', stack: 'at a\nat b', path: '/week', version: '1.101.0' });
  assert.equal(status, 204);
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes('\n'), '换行必须被转义成 \\n，整条一行');
  const json = JSON.parse(lines[0].replace('[client-error] ', ''));
  assert.deepEqual({ kind: json.kind, message: json.message, path: json.path, user: json.user, role: json.role }, { kind: 'unhandledrejection', message: 'boom', path: '/week', user: 7, role: 'dept_staff' });
});

test('字段截断、未知 kind 归为 error、非字符串丢弃', () => {
  const { lines } = run({ kind: 'drop table', message: 'x'.repeat(5000), stack: { evil: 1 }, path: 'p'.repeat(999) });
  const json = JSON.parse(lines[0].replace('[client-error] ', ''));
  assert.equal(json.kind, 'error');
  assert.equal(json.message.length, 500);
  assert.equal(json.stack, '');
  assert.equal(json.path.length, 200);
});

test('空报文不写日志', () => {
  const { lines, status } = run({});
  assert.equal(status, 204);
  assert.equal(lines.length, 0);
});

test('路由：必须登录 + 挂限流', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/index.js'), 'utf8');
  assert.match(src, /router\.post\('\/client-errors', \.\.\.auth, clientErrorLimiter, clientErrorController\.report\)/);
  assert.match(src, /const clientErrorLimiter = rateLimit\(\{[\s\S]*?max: process\.env\.AUDIT_MODE === '1' \? 100000 : 10,/);
});

test('浏览器扩展抛的错不写日志（chrome/moz/safari 扩展协议），我方堆栈在前的照常记录', () => {
  const ext = [
    { message: 'Cannot read properties of null', stack: "TypeError: Cannot read properties of null\n    at e (chrome-extension://abcdef/content.js:1:99)" },
    { message: 'x is undefined', stack: 'inject@moz-extension://1234-5678/inject.js:3:7' },
    { message: 'boom', stack: 'global code@safari-web-extension://ABC/script.js:1:1' },
    { message: 'Script at safari-extension://com.x/abc.js failed', stack: '' },
  ];
  for (const body of ext) {
    const { lines, status } = run(body);
    assert.equal(status, 204);
    assert.equal(lines.length, 0, `应被过滤: ${body.stack || body.message}`);
  }
  const ours = run({ message: 'boom', stack: 'Error: boom\n    at render (https://example.test/assets/index-abc.js:1:2)\n    at x (chrome-extension://abc/hook.js:1:1)' });
  assert.equal(ours.lines.length, 1, '我方代码在前：仍是我方问题，必须记录');
  const plain = run({ message: 'boom', stack: 'Error: boom\n    at render (/src/App.jsx:1:2)' });
  assert.equal(plain.lines.length, 1);
});
