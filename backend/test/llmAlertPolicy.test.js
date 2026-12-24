const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const file = path.resolve(__dirname, '../src/ai/services/aiLLMProvider.js');

function harness() {
  let now = 1000000, primaryOK = false, allFail = false, status = null;
  const failModels = new Set();
  const alerts = [], requests = [];
  const requireActual = createRequire(file), module = { exports: {} };
  const mocks = {
    axios: { post: async (_url, body, options) => {
      requests.push({ model: body.model, timeout: options.timeout });
      if (allFail || failModels.has(body.model) || (body.model === 'primary' && !primaryOK)) {
        const error = Object.assign(new Error('synthetic error'), { code: 'ECONNABORTED' });
        if (status) error.response = { status, data: {} };
        throw error;
      }
      return { data: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] } };
    } },
    '../../services/aiCallLogService': { logAICall: async () => {} },
    '../../services/adminAlertService': { notifyAdmin: async (...args) => { alerts.push(args); return true; } },
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    require: id => Object.hasOwn(mocks, id) ? mocks[id] : requireActual(id), module, exports: module.exports,
    process: { env: { AI_LLM_API_KEY: 'synthetic', AI_LLM_MODEL: 'primary', AI_LLM_FALLBACK_MODELS: 'backup' } },
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } },
    console: { warn() {}, error() {} }, setTimeout, clearTimeout,
  }, { filename: file });
  return { provider: module.exports, alerts, requests,
    primary: value => { primaryOK = value; }, failAll: () => { allFail = true; },
    status: value => { status = value; }, advance: value => { now += value; },
    fail: model => { failModels.add(model); } };
}

test('occasional timeouts fall back silently; a primary success resets the streak', async () => {
  const h = harness();
  await h.provider.call('s', 'u'); await h.provider.call('s', 'u');
  assert.equal(h.alerts.length, 0);
  h.primary(true); assert.equal(await h.provider.call('s', 'u'), 'ok');
  assert.equal(h.provider.getStatus().lastServedBy, 'primary');
  h.primary(false); await h.provider.call('s', 'u');
  assert.equal(h.alerts.length, 0);
});
test('three consecutive failures inside ten minutes produce a precise degraded-service alert', async () => {
  const h = harness();
  for (let i = 0; i < 3; i++) await h.provider.call('s', 'u');
  assert.equal(h.alerts.length, 1);
  assert.equal(h.alerts[0][0], 'llm_fallback_active');
  assert.match(h.alerts[0][1], /备用模型可用/);
  assert.doesNotMatch(h.alerts[0][2], /已降级为规则分析/);
});
test('the window is ten minutes total, not ten minutes between failures', async () => {
  const h = harness();
  await h.provider.call('s', 'u'); h.advance(9 * 60000);
  await h.provider.call('s', 'u'); h.advance(9 * 60000);
  await h.provider.call('s', 'u');
  assert.equal(h.alerts.length, 0);
});
test('all-model failure still alerts immediately, even on the first request', async () => {
  const h = harness(); h.failAll();
  await assert.rejects(h.provider.call('s', 'u'));
  assert.equal(h.alerts.filter(x => x[0] === 'llm_all_targets_failed').length, 1);
});
test('authentication and billing failures still alert immediately', async () => {
  for (const code of [401, 402]) {
    const h = harness(); h.status(code);
    await h.provider.call('s', 'u');
    assert.equal(h.alerts.length, 1);
    assert.match(h.alerts[0][0], /llm_(auth_failed|insufficient_balance)_/);
  }
});
test('normal-mode timeout remains bounded at the caller budget', async () => {
  const h = harness(); h.primary(true);
  await h.provider.call('s', 'u', { timeout: 45000, reasoningEffort: 'none' });
  assert.equal(h.requests[0].timeout, 45000);
});

test('replaying the observed nine-request batch does not emit a model-outage alert', async () => {
  const h = harness();
  for (const ok of [true, false, true, false, false, true, true, true, true]) {
    h.primary(ok);
    assert.equal(await h.provider.call('s', 'u', { timeout: 45000, reasoningEffort: 'none' }), 'ok');
    h.advance(20000);
  }
  assert.equal(h.alerts.length, 0);
  assert.equal(h.requests.filter(x => x.model === 'backup').length, 3);
});

test('临时指定的模型鉴权 / 余额失败：不熔断默认主模型，但仍然告警', async () => {
  for (const code of [401, 402]) {
    const h = harness(); h.status(code); h.fail('override-model');
    assert.equal(await h.provider.call('s', 'u', { model: 'override-model' }), 'ok', '兜底模型照常返回');
    const reason = code === 401 ? 'auth_failed' : 'insufficient_balance';
    const alert = h.alerts.find((x) => x[0] === `llm_${reason}_override:override-model`);
    assert.ok(alert, '临时模型失败必须告警');
    assert.match(alert[1], /override-model/);
    assert.doesNotMatch(alert[2], /已切回/, '告警不得声称已切回默认模型');
    assert.match(alert[2], /未因此停用默认主模型/);
    assert.equal(h.alerts.filter((x) => x[0].startsWith('llm_fallback_active')).length, 0);
    // 默认主模型没有被连带停用
    h.primary(true);
    assert.equal(await h.provider.call('s', 'u'), 'ok');
    assert.equal(h.requests.at(-1).model, 'primary');
  }
});
