/**
 * POPO 机器人 → AI 助理 2.0（工具循环 + 多轮会话）
 */
const test = require('node:test');
const assert = require('node:assert/strict');

Object.assign(process.env, {
  NODE_ENV: 'test', DB_DIALECT: 'sqlite', DB_STORAGE: ':memory:', AUDIT_MODE: '0',
  POPO_APP_KEY: 'test-key', POPO_APP_SECRET: 'test-app-secret', POPO_WEBHOOK_TOKEN: 'test-webhook-token',
  POPO_AES_KEY: '', POPO_INTERACTIVE_MODE: 'webhook', POPO_GROUP_READERS: '',
  AI_LLM_API_KEY: 'test-key', AI_LLM_MODEL: 'm-primary',
});
delete process.env.AI_LLM_FALLBACK_MODELS;
delete process.env.AI_LLM_EXTERNAL_FALLBACK_API_KEY;

const axios = require('axios');
const db = require('../src/models');
const { periodAt } = require('../src/utils/projectPeriod');
const popo = require('../src/services/popoService');
const bot = require('../src/services/popoBotService');
const llm = require('../src/ai/services/aiLLMProvider');
const agent = require('../src/ai/services/aiAgentLoopService');
const orchestrator = require('../src/ai/services/aiOrchestrator');
const popoAi = require('../src/ai/services/aiPopoChatService');

const period = periodAt();
const sends = [];
let admin, staff, dept, i = 0;
const ask = async (text, email, options = {}) => {
  const result = await bot.handleIncomingMessage({ senderEmail: email, text, messageId: 'pm' + ++i, ...options });
  assert.ok(result.ok, JSON.stringify(result));
  return sends.at(-1).content;
};
const account = (username, role, attrs = {}) => db.User.create({
  username, name: username, role, email: username + '@example.org', password_hash: 'fixture', ...attrs,
});
const origPost = axios.post;
let replies = [];

test.before(async () => {
  test.mock.method(popo, 'sendTextSafe', async (args) => { sends.push(args); return { ok: true }; });
  await db.sequelize.sync({ force: true });
  dept = await db.Department.create({ name: '甲部' });
  admin = await account('admin', 'admin');
  staff = await account('staff', 'dept_staff', { dept_id: dept.id });
  await account('cpson', 'cps_channel_viewer', { cps_role: 'channel_user', cps_channel_id: 1 });
  await db.Kpi.create({ dept_id: dept.id, year: period.year, quarter: period.quarter, indicator_name: 'GMV', target: 100, actual: 55, unit: '万元' });
  axios.post = async () => {
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return { data: next };
  };
});
test.after(async () => { axios.post = origPost; await db.sequelize.close(); });
test.beforeEach(async () => {
  replies = [];
  popoAi._internal.reset();
  await db.AiMessage.destroy({ where: {} });
  await db.AiConversation.destroy({ where: {} });
});

test('POPO 自由问答走 AI 2.0，按发送者落库多轮会话并附来源', async (t) => {
  const calls = [];
  t.mock.method(llm, 'isAvailable', () => true);
  t.mock.method(agent, 'runAgent', async (params) => {
    calls.push(params);
    return { text: '**当前**经营正常', sources: [{ type: 'kpi', id: 1, title: 'GMV ' + period.quarter }], suggestedFollowUps: [], toolCalls: [{ name: 'get_kpi_overview', ok: true }], grounding: { removed: 0, flagged: 0 } };
  });
  const first = await ask('本周值得优先推进什么？', 'staff@example.org');
  assert.match(first, /当前经营正常/);
  assert.doesNotMatch(first, /\*\*/);
  assert.match(first, /来源：GMV/);
  assert.equal(calls[0].userId, staff.id);
  assert.equal(calls[0].history.length, 0);
  assert.equal(calls[0].req.dataScope.type, 'self');

  const convs = await db.AiConversation.findAll({ where: { user_id: staff.id }, raw: true });
  assert.equal(convs.length, 1);
  const msgs = await db.AiMessage.findAll({ where: { conversation_id: convs[0].id }, order: [['id', 'ASC']], raw: true });
  assert.equal(msgs.length, 2);
  assert.match(msgs[1].tool_calls_json, /get_kpi_overview/);

  // 同一发送者第二轮：带上历史、复用同一会话
  await ask('接下来应该怎么做？', 'staff@example.org');
  assert.equal(calls[1].history.length, 2);
  assert.equal(calls[1].history[0].role, 'user');
  assert.equal((await db.AiConversation.count({ where: { user_id: staff.id } })), 1);

  // 另一发送者：独立会话、不带他人历史
  await ask('本周值得优先推进什么？', 'admin@example.org');
  assert.equal(calls[2].userId, admin.id);
  assert.equal(calls[2].history.length, 0);
  assert.equal((await db.AiConversation.count({ where: { user_id: admin.id } })), 1);
});

test('AI 2.0 失败时回落旧单轮链路；仅 CPS 权限账号不进入通用 AI', async (t) => {
  t.mock.method(llm, 'isAvailable', () => true);
  const agentMock = t.mock.method(agent, 'runAgent', async () => { throw new Error('gateway down'); });
  const chatMock = t.mock.method(orchestrator, 'handleChat', async () => ({ answer: '旧链路回答', isMock: false }));
  const text = await ask('本周值得优先推进什么？', 'staff@example.org');
  assert.match(text, /旧链路回答/);
  assert.equal(agentMock.mock.callCount(), 1);
  assert.equal(chatMock.mock.callCount(), 1);

  agentMock.mock.resetCalls();
  chatMock.mock.resetCalls();
  await ask('帮我分析一下', 'cpson@example.org');
  assert.equal(agentMock.mock.callCount(), 0);
  assert.equal(chatMock.mock.callCount(), 0);
});

test('POPO 真实走通工具循环：带数据范围执行工具并落库会话', async (t) => {
  t.mock.method(llm, 'isAvailable', () => true);
  replies = [
    {
      choices: [{
        message: { content: '', reasoning_content: '先查本季度 KPI，再判断。', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_kpi_overview', arguments: JSON.stringify({ year: period.year, quarter: period.quarter }) } }] },
        finish_reason: 'tool_calls',
      }],
    },
    { choices: [{ message: { content: '本季度暂无 KPI 数据。' }, finish_reason: 'stop' }] },
  ];
  const text = await ask('本季度指标怎么样？', 'admin@example.org');
  assert.match(text, /本季度暂无 KPI 数据/);
  assert.match(text, /思考：先查本季度 KPI，再判断。/);
  const conv = await db.AiConversation.findOne({ where: { user_id: admin.id }, raw: true });
  assert.ok(conv);
  const msgs = await db.AiMessage.findAll({ where: { conversation_id: conv.id }, order: [['id', 'ASC']], raw: true });
  assert.equal(msgs.length, 2);
  assert.match(msgs[1].tool_calls_json, /get_kpi_overview/);
});
