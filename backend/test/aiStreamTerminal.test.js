/**
 * 审计 R4 P1-14 残留：后端流式收尾必须校验上游终态。
 * 此前 streamOnce 在流 'end' 时无条件 resolve，控制器随后无条件发 done——
 * 网关掐断/上游崩溃导致的半截回答会被当成完整成功。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.AI_LLM_API_KEY = 'test-key';
process.env.AI_LLM_MODEL = 'm-primary';
delete process.env.AI_LLM_FALLBACK_MODELS;
delete process.env.AI_LLM_EXTERNAL_FALLBACK_API_KEY;
delete process.env.AUDIT_MODE;

const axios = require('axios');
const { sequelize, AiCallLog } = require('../src/models');
const provider = require('../src/ai/services/aiLLMProvider');
const aiController = require('../src/ai/controllers/aiController');
const context = require('../src/ai/services/aiContextService');

const origPost = axios.post;
let replies = [];
const sse = (lines) => Readable.from(lines.map((x) => Buffer.from(x)));

test.before(async () => {
  await sequelize.sync({ force: true });
  axios.post = async () => {
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return { data: typeof next === 'function' ? next() : next };
  };
});
test.after(async () => { axios.post = origPost; await sequelize.close(); });
test.beforeEach(async () => { replies = []; await AiCallLog.destroy({ where: {} }); });

test('收到 [DONE] 才算正常结束，返回完整内容', async () => {
  replies = [sse([
    'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
    'data: [DONE]\n\n',
  ])];
  const full = await provider.callStreamWithLog('S', 'U', { taskType: 'free_ask_stream', userId: null });
  assert.equal(full, '你好');
  const log = await AiCallLog.findOne({ order: [['id', 'DESC']], raw: true });
  assert.equal(log.success, 1);
});

test('思考模型的 reasoning_content 增量单独回调，不混入正文', async () => {
  replies = [sse([
    'data: {"choices":[{"delta":{"content":"","reasoning_content":"先算一下，"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"","reasoning_content":"再回答。"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"9.9 更大"}}]}\n\n',
    'data: [DONE]\n\n',
  ])];
  const reasoning = [];
  const full = await provider.callStreamWithLog('S', 'U', {
    taskType: 'agent_stream', userId: null, onReasoning: (d) => reasoning.push(d),
  });
  assert.equal(full, '9.9 更大');
  assert.deepEqual(reasoning, ['先算一下，', '再回答。']);
});

test('只有 finish_reason（没有 [DONE]）也算正常终态', async () => {
  replies = [sse([
    'data: {"choices":[{"delta":{"content":"好"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
  ])];
  const full = await provider.callStreamWithLog('S', 'U', { taskType: 'free_ask_stream', userId: null });
  assert.equal(full, '好');
  assert.equal((await AiCallLog.findOne({ order: [['id', 'DESC']], raw: true })).success, 1);
});

test('无 [DONE] 也无 finish_reason：流直接结束视为提前中断并抛错，日志记失败', async () => {
  replies = [sse([
    'data: {"choices":[{"delta":{"content":"半截"}}]}\n\n',
  ])];
  await assert.rejects(
    () => provider.callStreamWithLog('S', 'U', { taskType: 'free_ask_stream', userId: null }),
    /提前中断/,
  );
  const log = await AiCallLog.findOne({ order: [['id', 'DESC']], raw: true });
  assert.equal(log.success, 0);
  assert.match(log.error_message || '', /提前中断/);
});

test('上游在 SSE 里返回 error 事件：抛错而不是把已收到的片段当成功', async () => {
  replies = [sse([
    'data: {"choices":[{"delta":{"content":"前半段"}}]}\n\n',
    'data: {"error":{"message":"upstream boom"}}\n\n',
  ])];
  await assert.rejects(
    () => provider.callStreamWithLog('S', 'U', { taskType: 'free_ask_stream', userId: null }),
    /upstream boom/,
  );
  const log = await AiCallLog.findOne({ order: [['id', 'DESC']], raw: true });
  assert.equal(log.success, 0);
});

test('控制器：流中断且已吐字 → 发 error(partial) 而不是 done', async (t) => {
  const req = {
    body: { query: '现在进展如何', currentPage: 'dashboard' },
    access: { userId: 7, role: 'dept_manager', deptId: 3, dataScopeType: 'department' },
  };
  const chunks = [];
  const res = { setHeader() {}, flushHeaders() {}, write: (s) => chunks.push(s), end() {}, on() {} };
  t.mock.method(context, 'assembleContext', async (options) => ({ ...options, pageData: {}, derivedSignals: {} }));
  t.mock.method(provider, 'isAvailable', () => true);
  // 新链路：决策轮探测到网关不支持 tools → 回落旧链路
  t.mock.method(provider, 'callMessagesWithLog', async () => {
    const err = new Error('tools unsupported');
    err.toolsUnsupported = true;
    throw err;
  });
  t.mock.method(provider, 'callStreamWithLog', async (_s, _u, _o, write) => {
    write('前半段内容');
    throw new Error('LLM 流式响应提前中断（未收到 [DONE] 或 finish_reason）');
  });
  await aiController.streamChat(req, res);
  const out = chunks.join('');
  assert.match(out, /"type":"content","text":"前半段内容"/);
  assert.match(out, /"type":"error","partial":true/);
  assert.doesNotMatch(out, /"type":"done"/, '中断的流绝不能再发成功 done');
});
