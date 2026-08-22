/**
 * 失败提示的分类文案 —— 2026-08-23 打磨。
 * ---------------------------------------------------------------------------
 * 「保存失败」四个字，用户分不出是自己填错了、网断了、还是服务挂了，
 * 而这三种情况的下一步动作完全不同。这里锁住每一类失败都能给出可行动的话。
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

/** 把前端那段纯逻辑抠出来跑（不引 antd，注入一个假的 message 收集输出） */
function loadNotify() {
  const src = fs.readFileSync(
    path.join(__dirname, '../../frontend/src/utils/constants.js'), 'utf8');
  const body = src.match(/export function notifyFetchError[\s\S]*?\n\}/)[0]
    .replace('export function', 'function');
  const sink = [];
  // eslint-disable-next-line no-new-func
  const fn = new Function('message', `${body}; return notifyFetchError;`)({
    error: (t) => sink.push(t),
  });
  return { fn, sink };
}

test('失败提示按原因分类，且每一类都能弹出来', () => {
  const { fn, sink } = loadNotify();

  assert.match(fn({ code: 403 }, '保存失败'), /权限/);
  assert.match(fn({ code: 401 }, '保存失败'), /登录/);
  assert.match(fn({ message: 'timeout of 10000ms exceeded' }, '保存失败'), /超时/);
  assert.match(fn({ message: 'Network Error' }, '保存失败'), /连不上服务器/);
  assert.match(fn({ code: 500 }, '保存失败'), /服务端出错/);
  // 服务端给了具体原因就带上，别用泛化文案盖掉
  assert.match(fn({ message: '该季度已归档，不能修改' }, '保存失败'), /该季度已归档/);
  // 什么都没有时才回退
  assert.strictEqual(fn({}, '保存失败'), '保存失败');

  assert.strictEqual(sink.length, 7, '每一次调用都必须真的弹出提示，一条都不能少');
});

test('403 说的是权限，不能混成"系统故障"', () => {
  const { fn } = loadNotify();
  const t = fn({ code: 403, message: '你的账号没有这部分数据的权限' }, '获取数据失败');
  assert.ok(!/故障|出错/.test(t), `403 文案不该出现故障字样：${t}`);
});
