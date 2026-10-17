const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function harness() {
  let clock = 0, calls = 0, status = 200;
  const timers = new Set();
  const box = {
    module: { exports: {} },
    process: { env: { COMPASS_URL: 'https://example.invalid' } },
    Date: { now: () => clock }, AbortController,
    setTimeout: () => { const id = {}; timers.add(id); return id; },
    clearTimeout: id => timers.delete(id),
    fetch: async () => { calls++; return { status, json: async () => ({ ok: true }), headers: { get: () => null } }; },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/services/compassService.js'), 'utf8'), box);
  return { service: box.module.exports, timers, calls: () => calls, advance: n => { clock += n; }, fail: () => { status = 503; } };
}

test('公共健康检查合并并发请求，15 秒内复用，过期后重新查询并清理计时器', async () => {
  const h = harness();
  await Promise.all([h.service.health(), h.service.health(), h.service.health()]);
  assert.equal(h.calls(), 1);
  await h.service.health();
  assert.equal(h.calls(), 1);
  h.advance(15001);
  await h.service.health();
  assert.equal(h.calls(), 2);
  assert.equal(h.timers.size, 0);
});

test('健康检查失败不伪装成旧成功，释放 pending 和计时器供后续重试', async () => {
  const h = harness();
  await h.service.health();
  h.advance(15001); h.fail();
  await assert.rejects(h.service.health(), { code: 'COMPASS_UNHEALTHY' });
  await assert.rejects(h.service.health(), { code: 'COMPASS_UNHEALTHY' });
  assert.equal(h.calls(), 3);
  assert.equal(h.timers.size, 0);
});
