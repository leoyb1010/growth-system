/**
 * AI 助理改造：工具层 / 多轮会话 / Agent 工具循环
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.AI_LLM_API_KEY = 'test-key';
process.env.AI_LLM_MODEL = 'm-primary';
delete process.env.AI_LLM_FALLBACK_MODELS;
delete process.env.AI_LLM_EXTERNAL_FALLBACK_API_KEY;
delete process.env.AUDIT_MODE;

const axios = require('axios');
const { sequelize, User, AiConversation, AiMessage } = require('../src/models');
const { listOpenAiTools, listToolDefs } = require('../src/ai/tools/toolRegistry');
const { runTool } = require('../src/ai/tools/toolRunner');
const convSvc = require('../src/ai/services/aiConversationService');
const agent = require('../src/ai/services/aiAgentLoopService');

const origPost = axios.post;
let replies = [];
let requestBodies = [];

test.before(async () => {
  await sequelize.sync({ force: true });
  await User.create({ username: 'agent_u1', name: 'A', role: 'admin', password_hash: 'x', status: 'active' });
  await User.create({ username: 'agent_u2', name: 'B', role: 'dept_staff', password_hash: 'x', status: 'active' });
  axios.post = async (_url, body) => {
    requestBodies.push(body);
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return { data: typeof next === 'function' ? next() : next };
  };
});
test.after(async () => { axios.post = origPost; await sequelize.close(); });
test.beforeEach(async () => {
  replies = [];
  requestBodies = [];
  await AiMessage.destroy({ where: {} });
  await AiConversation.destroy({ where: {} });
});

const allReq = () => ({
  access: { userId: 1, permissions: ['*'] },
  user: { id: 1, name: 'tester' },
  dataScope: { type: 'all' },
});

test('工具注册表：8 个只读工具，OpenAI tools 格式合法', () => {
  const defs = listToolDefs();
  assert.equal(defs.length, 8);
  const tools = listOpenAiTools();
  assert.equal(tools.length, 8);
  for (const t of tools) {
    assert.equal(t.type, 'function');
    assert.ok(t.function.name && t.function.description);
    assert.equal(t.function.parameters.type, 'object');
  }
});

test('工具执行器：无权限返回 denied；缺数据范围拒绝；未知工具 ok=false', async () => {
  const noPerm = await runTool('get_kpi_overview', {}, { access: { userId: 1, permissions: [] }, dataScope: { type: 'all' } });
  assert.equal(noPerm.ok, false);
  assert.equal(noPerm.denied, true);

  const noScope = await runTool('get_kpi_overview', {}, { access: { userId: 1, permissions: ['*'] } });
  assert.equal(noScope.ok, false);
  assert.equal(noScope.denied, true);

  const unknown = await runTool('nope', {}, allReq());
  assert.equal(unknown.ok, false);
  assert.equal(unknown.denied, false);
});

test('工具执行器：有权限 + all 范围可查询 KPI（空库返回 ok）', async () => {
  const r = await runTool('get_kpi_overview', { year: 2026, quarter: 'Q1' }, allReq());
  assert.equal(r.ok, true);
  assert.equal(r.denied, false);
  assert.equal(typeof r.summary, 'string');
});

test('会话服务：创建/追加/列表/读取/删除，且按用户隔离', async () => {
  const conv = await convSvc.ensureConversation(1, null, '本周有哪些高风险项目？请列出来');
  assert.ok(conv.id);
  assert.equal(conv.title, '本周有哪些高风险项目？请列出来');

  await convSvc.appendTurn({
    conversationId: conv.id, userId: 1,
    userContent: '本周有哪些高风险项目？', assistantContent: '有 2 个。',
    sources: [{ type: 'project', id: 3, title: 'A' }], followUps: ['看详情'], toolCalls: [{ name: 'search_projects', ok: true }],
  });

  const list = await convSvc.listConversations(1);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, conv.id);

  const data = await convSvc.getConversationMessages(conv.id, 1);
  assert.equal(data.messages.length, 2);
  assert.equal(data.messages[0].role, 'user');
  assert.equal(data.messages[1].role, 'assistant');
  assert.deepEqual(data.messages[1].sources, [{ type: 'project', id: 3, title: 'A' }]);

  // 其他用户不可读写/删除
  assert.equal(await convSvc.getConversationMessages(conv.id, 2), null);
  assert.equal(await convSvc.deleteConversation(conv.id, 2), false);
  const other = await convSvc.ensureConversation(2, conv.id, '串号尝试');
  assert.notEqual(other.id, conv.id);

  assert.equal(await convSvc.deleteConversation(conv.id, 1), true);
  assert.equal((await convSvc.listConversations(1)).length, 0);
});

test('Agent 循环：决策轮调用工具 → 执行 → 终答，事件顺序正确', async () => {
  replies = [
    {
      choices: [{
        message: {
          content: '',
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_kpi_overview', arguments: '{"quarter":"Q1"}' } }],
        },
        finish_reason: 'tool_calls',
      }],
    },
    { choices: [{ message: { content: 'Q1 暂无 KPI 数据。' }, finish_reason: 'stop' }] },
  ];
  const events = [];
  const res = await agent.runAgent({
    query: 'Q1 指标怎么样？',
    history: [],
    currentPage: 'kpis',
    currentObject: { year: 2026, quarter: 'Q1' },
    currentUser: { id: 1, role: 'admin' },
    access: { userId: 1, permissions: ['*'] },
    req: allReq(),
    userId: 1,
    send: (e) => events.push(e),
  });
  const types = events.map((e) => e.type);
  assert.deepEqual(types.slice(0, 2), ['tool_call', 'tool_result']);
  assert.equal(events[0].name, 'get_kpi_overview');
  assert.equal(events[0].label, '查询 KPI');
  assert.equal(events[1].ok, true);
  assert.equal(res.text, 'Q1 暂无 KPI 数据。');
  assert.ok(Array.isArray(res.suggestedFollowUps));
  assert.ok(res.toolCalls.some((t) => t.name === 'get_kpi_overview'));
});

test('Agent 循环：助理走思考模型 + 高思考档，推理过程以 thinking 事件透传', async () => {
  replies = [
    {
      choices: [{
        message: {
          content: '', reasoning_content: '先查一下 Q1 KPI。',
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_kpi_overview', arguments: '{"quarter":"Q1"}' } }],
        },
        finish_reason: 'tool_calls',
      }],
    },
    { choices: [{ message: { content: 'Q1 暂无 KPI 数据。', reasoning_content: '工具没数据，如实回答。' }, finish_reason: 'stop' }] },
  ];
  const events = [];
  const res = await agent.runAgent({
    query: 'Q1 指标怎么样？', history: [], currentPage: 'kpis', currentObject: { year: 2026, quarter: 'Q1' },
    currentUser: { id: 1, role: 'admin' }, access: { userId: 1, permissions: ['*'] }, req: allReq(), userId: 1,
    send: (e) => events.push(e),
  });
  assert.equal(res.text, 'Q1 暂无 KPI 数据。');
  assert.equal(requestBodies.length, 2);
  for (const body of requestBodies) {
    assert.equal(body.model, 'cn/kimi-k3.1-pro-highspeed');
    assert.equal(body.reasoning_effort, 'high');
    assert.equal(body.max_tokens, 4096);
  }
  const thinking = events.filter((e) => e.type === 'thinking').map((e) => e.text).join('');
  assert.equal(thinking, '先查一下 Q1 KPI。工具没数据，如实回答。');
  assert.ok(events.findIndex((e) => e.type === 'thinking') < events.findIndex((e) => e.type === 'content'));
});

test('Agent 循环：网关不支持 tools → 抛 toolsUnsupported 供 controller 兜底', async () => {
  const err = new Error('bad request');
  err.response = { status: 400, data: { error: 'tools not supported' } };
  replies = [err];
  await assert.rejects(
    () => agent.runAgent({
      query: '你好', history: [], currentPage: 'dashboard', currentObject: {},
      currentUser: { id: 1, role: 'admin' },
      access: { userId: 1, permissions: ['*'] }, req: allReq(), userId: 1, send: () => {},
    }),
    (e) => e.toolsUnsupported === true,
  );
});

test('数字核验门控：编造数字的句子被剔除，真实数字保留', () => {
  const { contextNumbers } = require('../src/ai/utils/numberGrounding');
  const ctx = contextNumbers('目标 1000，实际 800，完成率 80%');
  const out = [];
  const gate = agent._internal.createSentenceGate(ctx, (t) => out.push(t));
  gate.push('完成率 80%。编造数字 7777。');
  const r = gate.finish();
  const text = out.join('');
  assert.match(text, /80%/);
  assert.doesNotMatch(text, /7777/);
  assert.equal(r.removed, 1);
});

test('系统提示词包含锚点与角色；追问生成去重且 ≤3 条', () => {
  const sp = agent._internal.buildSystemPrompt({
    currentPage: 'projects', currentObject: { projectId: 9, year: 2026, quarter: 'Q2' },
    currentUser: { role: 'dept_manager' },
  });
  assert.match(sp, /页面：projects/);
  assert.match(sp, /项目 #9/);
  assert.match(sp, /dept_manager/);
  const fu = agent._internal.buildFollowUps([{ name: 'search_projects' }], 'projects');
  assert.ok(fu.length >= 1 && fu.length <= 3);
  assert.equal(new Set(fu).size, fu.length);
});
