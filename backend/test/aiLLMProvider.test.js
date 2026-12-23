const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

const providerPath = '../src/ai/services/aiLLMProvider';

function reloadProviderWithEnv(env = {}) {
  const resolved = require.resolve(providerPath);
  delete require.cache[resolved];
  Object.assign(process.env, env);
  return require(providerPath);
}

test('LLM provider records auth failures without leaking API keys', async () => {
  const oldKey = process.env.AI_LLM_API_KEY;
  const oldPost = axios.post;
  const oldConsoleError = console.error;
  axios.post = async () => {
    const err = new Error('unauthorized');
    err.response = { status: 401, data: { error: 'bad key' } };
    throw err;
  };
  console.error = () => {};

  try {
    const provider = reloadProviderWithEnv({ AI_LLM_API_KEY: 'secret-test-key' });
    assert.equal(provider.isAvailable(), true);
    await assert.rejects(() => provider.call('system', 'user'), /鉴权失败/);

    const status = provider.getStatus();
    assert.equal(status.available, false);
    assert.equal(status.configured, true);
    assert.equal(status.lastError, 'auth_failed');
    assert.equal(status.lastHttpStatus, 401);
    assert.equal(JSON.stringify(status).includes('secret-test-key'), false);
  } finally {
    axios.post = oldPost;
    console.error = oldConsoleError;
    if (oldKey === undefined) delete process.env.AI_LLM_API_KEY;
    else process.env.AI_LLM_API_KEY = oldKey;
    delete require.cache[require.resolve(providerPath)];
  }
});

test('LLM provider 透传单次调用的思考模型与思考档，并回传 reasoning_content', async () => {
  const oldKey = process.env.AI_LLM_API_KEY;
  const oldEffort = process.env.AI_LLM_REASONING_EFFORT;
  const oldPost = axios.post;
  let capturedBody = null;

  axios.post = async (_url, body) => {
    capturedBody = body;
    return { data: { choices: [{ message: { content: '答', reasoning_content: '想' }, finish_reason: 'stop' }] } };
  };

  try {
    const provider = reloadProviderWithEnv({ AI_LLM_API_KEY: 'secret-test-key', AI_LLM_REASONING_EFFORT: 'default' });
    const result = await provider.callMessages([{ role: 'user', content: '问' }], { model: 'cn/kimi-k3.1-pro-highspeed', reasoningEffort: 'high' });
    assert.equal(capturedBody.model, 'cn/kimi-k3.1-pro-highspeed');
    assert.equal(capturedBody.reasoning_effort, 'high');
    assert.equal(result.content, '答');
    assert.equal(result.reasoning, '想');
  } finally {
    axios.post = oldPost;
    if (oldKey === undefined) delete process.env.AI_LLM_API_KEY;
    else process.env.AI_LLM_API_KEY = oldKey;
    if (oldEffort === undefined) delete process.env.AI_LLM_REASONING_EFFORT;
    else process.env.AI_LLM_REASONING_EFFORT = oldEffort;
    delete require.cache[require.resolve(providerPath)];
  }
});

test('LLM provider allows disabling response_format for JSON prompts', async () => {
  const oldKey = process.env.AI_LLM_API_KEY;
  const oldPost = axios.post;
  let capturedBody = null;

  axios.post = async (_url, body) => {
    capturedBody = body;
    return { data: { choices: [{ message: { content: '{"ok":true}' } }] } };
  };

  try {
    const provider = reloadProviderWithEnv({ AI_LLM_API_KEY: 'secret-test-key' });
    const result = await provider.chatJSON({ prompt: 'return json', responseFormat: false });
    assert.deepEqual(result, { ok: true });
    assert.equal(Object.prototype.hasOwnProperty.call(capturedBody, 'response_format'), false);
  } finally {
    axios.post = oldPost;
    if (oldKey === undefined) delete process.env.AI_LLM_API_KEY;
    else process.env.AI_LLM_API_KEY = oldKey;
    delete require.cache[require.resolve(providerPath)];
  }
});

const FALLBACK_ENV = {
  AI_LLM_API_KEY: 'secret-test-key',
  AI_LLM_MODEL: 'primary-model',
  AI_LLM_FALLBACK_MODELS: 'go/fb-one, go/fb-thinking@low',
  AI_LLM_EXTERNAL_FALLBACK_API_KEY: 'external-secret',
  AI_LLM_EXTERNAL_FALLBACK_MODEL: 'external-model',
  AI_LLM_EXTERNAL_FALLBACK_BASE_URL: 'https://external.example.com/v1',
};

test('Gemini 4 accepts legacy none effort without a small thinking budget or sampling parameters', async () => {
  const saved = { ...process.env };
  const oldPost = axios.post;
  const requests = [];
  try {
    delete process.env.AI_LLM_FALLBACK_MODELS;
    delete process.env.AI_LLM_EXTERNAL_FALLBACK_API_KEY;
    const provider = reloadProviderWithEnv({
      AI_LLM_API_KEY: 'test-key', AI_LLM_MODEL: 'gemini-4-hydrogen-xhigh', AI_LLM_REASONING_EFFORT: 'none',
    });
    axios.post = async (_url, body, config) => {
      requests.push({ body, timeout: config.timeout });
      return { data: { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] } };
    };
    assert.equal(await provider.call('system', 'user', { maxTokens: 32, temperature: 0.2, timeout: 15000 }), 'OK');
    assert.equal(requests[0].body.reasoning_effort, 'low');
    assert.equal(requests[0].body.max_tokens, 65536);
    assert.equal('temperature' in requests[0].body, false);
    assert.equal(requests[0].timeout, 90000);
    await provider.call('system', 'user', { reasoningEffort: 'high' });
    assert.equal(requests[1].body.reasoning_effort, 'high');
    await provider.call('system', 'user', { model: 'other-model', maxTokens: 32, temperature: 0.2, timeout: 15000 });
    assert.equal(requests[2].body.reasoning_effort, 'none');
    assert.equal(requests[2].body.max_tokens, 32);
    assert.equal(requests[2].body.temperature, 0.2);
    assert.equal(requests[2].timeout, 15000);
  } finally {
    axios.post = oldPost;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    delete require.cache[require.resolve(providerPath)];
  }
});

async function withFallbackEnv(fn) {
  const saved = {};
  for (const k of Object.keys(FALLBACK_ENV)) saved[k] = process.env[k];
  const oldPost = axios.post;
  const oldWarn = console.warn;
  const oldError = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    const provider = reloadProviderWithEnv(FALLBACK_ENV);
    await fn(provider);
  } finally {
    axios.post = oldPost;
    console.warn = oldWarn;
    console.error = oldError;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    delete require.cache[require.resolve(providerPath)];
  }
}

test('LLM provider falls back through the chain in order and honors per-model effort', async () => {
  await withFallbackEnv(async (provider) => {
    const seen = [];
    axios.post = async (url, body, opts) => {
      seen.push({ url, model: body.model, effort: body.reasoning_effort, auth: opts.headers.Authorization });
      if (body.model === 'primary-model') {
        const err = new Error('boom');
        err.response = { status: 503, data: {} };
        throw err;
      }
      if (body.model === 'go/fb-one') return { data: { choices: [{ message: { content: '' }, finish_reason: 'stop' }] } };
      return { data: { choices: [{ message: { content: 'from-thinking' }, finish_reason: 'stop' }] } };
    };
    const options = {};
    const out = await provider.call('sys', 'user', options);
    assert.equal(out, 'from-thinking');
    assert.deepEqual(seen.map((s) => s.model), ['primary-model', 'go/fb-one', 'go/fb-thinking']);
    assert.equal(seen[0].effort, 'none');
    assert.equal(seen[2].effort, 'low');
    assert.equal(options.__servedBy, 'fb:fb-thinking');
    assert.equal(provider.getStatus().lastServedBy, 'go/fb-thinking');
  });
});

test('LLM provider reaches the external DeepSeek fallback when the gateway is down', async () => {
  await withFallbackEnv(async (provider) => {
    const seen = [];
    axios.post = async (url, body, opts) => {
      seen.push({ url, auth: opts.headers.Authorization });
      if (!url.startsWith('https://external.example.com')) {
        const err = new Error('connect ECONNREFUSED');
        err.code = 'ECONNREFUSED';
        throw err;
      }
      return { data: { choices: [{ message: { content: 'external-ok' }, finish_reason: 'stop' }] } };
    };
    assert.equal(await provider.call('sys', 'user'), 'external-ok');
    const last = seen[seen.length - 1];
    assert.equal(last.url, 'https://external.example.com/v1/chat/completions');
    assert.equal(last.auth, 'Bearer external-secret');
    assert.equal(seen.length, 4);
    assert.equal(JSON.stringify(provider.getStatus()).includes('secret'), false);
  });
});

test('LLM provider skips an auth-failed primary on later calls', async () => {
  await withFallbackEnv(async (provider) => {
    const seen = [];
    axios.post = async (_url, body) => {
      seen.push(body.model);
      if (body.model === 'primary-model') {
        const err = new Error('unauthorized');
        err.response = { status: 401, data: {} };
        throw err;
      }
      return { data: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] } };
    };
    await provider.call('s', 'u');
    await provider.call('s', 'u');
    assert.deepEqual(seen, ['primary-model', 'go/fb-one', 'go/fb-one']);
    assert.equal(provider.isAvailable(), true);
  });
});
