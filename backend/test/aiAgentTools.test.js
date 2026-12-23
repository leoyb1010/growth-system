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

test('工具注册表：16 个只读工具，OpenAI tools 格式合法', () => {
  const defs = listToolDefs();
  assert.equal(defs.length, 16);
  const tools = listOpenAiTools();
  assert.equal(tools.length, 16);
  for (const t of tools) {
    assert.equal(t.type, 'function');
    assert.ok(t.function.name && t.function.description);
    assert.equal(t.function.parameters.type, 'object');
  }
  const names = defs.map((d) => d.name);
  for (const n of ['web_search', 'query_opportunities', 'query_health_checks', 'query_weekly_insight', 'query_alerts', 'query_aso_keywords', 'query_cps_insights', 'query_monthly_work']) {
    assert.ok(names.includes(n), n);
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
  assert.match(sp, /KPI 完成率 = 实际 \/ 目标/);
  assert.match(sp, /web_search/);
  const fu = agent._internal.buildFollowUps([{ name: 'search_projects' }], 'projects');
  assert.ok(fu.length >= 1 && fu.length <= 3);
  assert.equal(new Set(fu).size, fu.length);
});

test('web_search：外部结果标 external 且带链接来源；内部名称与金额编号拒绝外发', async () => {
  const webSearch = require('../src/services/search/webSearchAdapter');
  const { Department, Project } = require('../src/models');
  const dept = await Department.create({ name: '检索测试部门' });
  await Project.create({ dept_id: dept.id, type: '渠道', name: '星云渠道拓展计划', owner_name: '张三', quarter: 'Q4', year: 2026, status: '进行中' });

  const origSearch = webSearch.search;
  const origCfg = webSearch.isConfigured;
  const calls = [];
  webSearch.isConfigured = () => true;
  webSearch.search = async (q, opt) => {
    calls.push({ q, opt });
    return [{ title: '行业报告', url: 'https://example.com/a', snippet: '市场规模 500 亿元', published: '2026-12-01' }];
  };
  try {
    const ok = await runTool('web_search', { query: '教育硬件 市场规模' }, allReq());
    assert.equal(ok.ok, true);
    assert.equal(ok.external, true);
    assert.equal(ok.data.results[0].url, 'https://example.com/a');
    assert.equal(ok.sources[0].type, 'web');
    assert.equal(ok.sources[0].url, 'https://example.com/a');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opt.budgetMs, 22000);

    for (const q of ['星云渠道拓展计划 进展', '张三 负责什么', '订单 20261223 情况']) {
      const r = await runTool('web_search', { query: q }, allReq());
      assert.equal(r.ok, false, q);
      assert.equal(r.denied, true, q);
    }
    assert.equal(calls.length, 1, '被拒的查询不得出网');
  } finally {
    webSearch.search = origSearch;
    webSearch.isConfigured = origCfg;
  }

  webSearch.isConfigured = () => false;
  try {
    const off = await runTool('web_search', { query: '行业动态' }, allReq());
    assert.equal(off.ok, false);
    assert.match(off.summary, /未配置/);
  } finally { webSearch.isConfigured = origCfg; }
});

test('商机 / 体检 / 预警 / 洞察：按数据范围与角色隔离', async () => {
  const {
    Department, Project, ProjectOpportunity, ProjectHealthCheck, WeeklyInsight, ForecastAlertEvent,
  } = require('../src/models');
  const [d1, d2] = await Department.bulkCreate([{ name: '范围一' }, { name: '范围二' }]);
  const p1 = await Project.create({ dept_id: d1.id, type: '渠道', name: '范围一项目', owner_name: '甲', quarter: 'Q4', year: 2026, status: '进行中' });
  const p2 = await Project.create({ dept_id: d2.id, type: '渠道', name: '范围二项目', owner_name: '乙', quarter: 'Q4', year: 2026, status: '进行中' });
  await ProjectOpportunity.create({ project_id: p1.id, dept_id: d1.id, opportunity_type: 'partner', source_type: 'web', title: '线索一', confidence: 'high', status: 'new', source_url: 'https://example.com/x', dedupe_hash: 'h1' });
  await ProjectOpportunity.create({ project_id: p2.id, dept_id: d2.id, opportunity_type: 'partner', source_type: 'internal', title: '线索二', confidence: 'low', status: 'new', dedupe_hash: 'h2' });
  await ProjectHealthCheck.create({
    project_id: p1.id, trigger: 'cron', generated_by: 'ai', confidence: '中',
    result_json: JSON.stringify({
      root_cause: '法务阻塞', followthrough: { fulfilled: false, note: '未上升' },
      extension: { next_steps: ['上升求助'], risks: ['长期阻塞'] }, suggestions: [{ title: '提交模式说明' }],
    }),
  });
  const deptReq = (deptId) => ({
    access: { userId: 2, permissions: ['*'], role: 'department_manager' },
    user: { id: 2, name: 'B' },
    dataScope: { type: 'department', deptId, userId: 2 },
  });

  const a = await runTool('query_opportunities', {}, deptReq(d1.id));
  assert.equal(a.ok, true);
  assert.deepEqual(a.data.items.map((i) => i.title), ['线索一']);
  assert.equal(a.data.items[0].source_url, 'https://example.com/x');
  const b = await runTool('query_opportunities', {}, deptReq(d2.id));
  assert.deepEqual(b.data.items.map((i) => i.title), ['线索二']);
  const cross = await runTool('query_opportunities', { projectId: p2.id }, deptReq(d1.id));
  assert.equal(cross.denied, true);

  const h1 = await runTool('query_health_checks', {}, deptReq(d1.id));
  assert.equal(h1.data.items[0].root_cause, '法务阻塞');
  assert.equal(h1.data.items[0].followthrough.fulfilled, false);
  const h2 = await runTool('query_health_checks', {}, deptReq(d2.id));
  assert.equal(h2.data.items.length, 0);

  await WeeklyInsight.create({
    week_start: '2026-12-14', week_end: '2026-12-20', status: 'pending', generated_by: 'ai',
    result_json: JSON.stringify({ headline: 'GMV 小幅上调', attribution_chain: [{ level: 'company', subject: '公司', finding: 'x', evidence: 'y' }], actions: [{ title: '复盘' }] }),
  });
  const denied = await runTool('query_weekly_insight', {}, deptReq(d1.id));
  assert.equal(denied.denied, true);
  const allowed = await runTool('query_weekly_insight', {}, { ...allReq(), access: { userId: 1, permissions: ['*'], role: 'super_admin' } });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.data.items[0].headline, 'GMV 小幅上调');

  await ForecastAlertEvent.create({ rule_code: 'gap', level: 'high', scope_type: 'dept', scope_id: d1.id, indicator: 'GMV', title: '部门一缺口', message: '缺口 100 万', status: 'open' });
  await ForecastAlertEvent.create({ rule_code: 'gap', level: 'high', scope_type: 'company', scope_id: 0, indicator: 'GMV', title: '公司缺口', message: '缺口 900 万', status: 'open' });
  const f1 = await runTool('query_alerts', { domain: 'forecast' }, deptReq(d1.id));
  assert.deepEqual(f1.data.forecast.map((x) => x.title), ['部门一缺口']);
  const fSelf = await runTool('query_alerts', { domain: 'forecast' }, {
    access: { userId: 2, permissions: ['*'] }, user: { id: 2 }, dataScope: { type: 'self', deptId: d1.id, userId: 2 },
  });
  assert.equal(fSelf.denied, true);
});

test('数字核验：标明来自外部的句子可用外部数字，未标明的与内部数据仍被剔除', () => {
  const { contextNumbers, groundText } = require('../src/ai/utils/numberGrounding');
  const ctx = contextNumbers('目标 1000，实际 800');
  const ext = contextNumbers('2026 年市场规模 500 亿元');
  assert.equal(groundText('外部检索显示市场规模 500 亿元。', ctx, ext).removed, 0);
  // 未标明来源：整句只有未核实数字 → 标「未核实」而不是放行
  assert.equal(groundText('市场规模 500 亿元。', ctx, ext).flagged, 1);
  // 外部数字不能顶替内部数据（77% 无法由 800/1000 推出）
  assert.equal(groundText('完成率 77%。', ctx, ext).flagged, 1);
  // 内部句保留、未标明的外部句被删
  const mixed = groundText('实际 800。市场规模 500 亿元。', ctx, ext);
  assert.equal(mixed.removed, 1);
  assert.equal(mixed.text, '实际 800。');
  assert.equal(groundText('实际 800。', ctx, null).removed, 0);
});

test('新增工具冒烟：空库与有数据时都能返回，不抛错；ASO 关键词明细带排名与花费', async () => {
  const { Department, AsoProduct, AsoKeyword, AsoDailyKeywordMetric, CpsInsight, CpsDailyBrief, MonthlyTask, Achievement } = require('../src/models');
  const webSearch = require('../src/services/search/webSearchAdapter');
  const origCfg = webSearch.isConfigured;
  webSearch.isConfigured = () => false;
  try {
    const names = ['query_opportunities', 'query_health_checks', 'query_alerts', 'query_aso_keywords', 'query_cps_insights', 'query_monthly_work', 'web_search'];
    for (const n of names) {
      const r = await runTool(n, {}, allReq());
      assert.equal(typeof r.ok, 'boolean', n);
      assert.equal(typeof r.summary, 'string', n);
    }
    assert.equal((await runTool('query_monthly_work', { type: 'achievement' }, allReq())).ok, true);
    assert.equal((await runTool('query_alerts', { domain: 'cps' }, allReq())).ok, true);

    const dept = await Department.create({ name: '冒烟部门' });
    const product = await AsoProduct.create({ code: 'smoke', name: '冒烟产品' });
    const kw = await AsoKeyword.create({ product_id: product.id, keyword: '背单词' });
    const other = await AsoKeyword.create({ product_id: product.id, keyword: '词典' });
    await AsoDailyKeywordMetric.bulkCreate([
      { stat_date: '2026-12-22', product_id: product.id, keyword_id: kw.id, current_rank: 1, yesterday_rank: 3, best_rank: 1, today_volume: 900, cost_amount: 120, is_t1: true, is_t3: true, is_t10: true },
      { stat_date: '2026-12-22', product_id: product.id, keyword_id: other.id, current_rank: 8, yesterday_rank: 6, best_rank: 5, today_volume: 300, cost_amount: 40, is_t1: false, is_t3: false, is_t10: true },
      { stat_date: '2026-12-23', product_id: product.id, keyword_id: kw.id, current_rank: 2, yesterday_rank: 1, best_rank: 1, today_volume: 950, cost_amount: 150, is_t1: false, is_t3: true, is_t10: true },
    ]);
    const top = await runTool('query_aso_keywords', { sort: 'volume', limit: 5 }, allReq());
    assert.equal(top.ok, true);
    assert.equal(top.data.as_of, '2026-12-23');
    assert.equal(top.data.total, 1, '只取最新一天');
    assert.equal(top.data.items[0].keyword, '背单词');
    assert.equal(top.data.items[0].rank, 2);
    assert.equal(top.data.items[0].cost, 150);
    const t1 = await runTool('query_aso_keywords', { onlyT1: true }, allReq());
    assert.equal(t1.data.total, 0, '最新一天没有 T1 词');
    const byCost = await runTool('query_aso_keywords', { sort: 'cost', keyword: '词' }, allReq());
    assert.equal(byCost.data.items[0].keyword, '背单词');

    await CpsInsight.create({ insight_date: '2026-12-22', last_seen_date: '2026-12-23', seen_days: 2, insight_type: 'problem', priority: 'P1', title: '退款率异常', evidence: '近 7 天退款率 12%', impact_amount: 35000, impact_basis: '退款笔数×客单价', suggested_action: '复盘链路', fingerprint: 'smoke-1', status: 'open' });
    await CpsDailyBrief.create({ brief_date: '2026-12-22', mode: 'rule', headline: '昨日平稳', body: '无重大异常' });
    const cps = await runTool('query_cps_insights', {}, allReq());
    assert.equal(cps.ok, true);
    assert.equal(cps.data.insights[0].title, '退款率异常');
    assert.equal(cps.data.daily_brief.date, '2026-12-22');

    const ym = '2026-12';
    await MonthlyTask.create({ dept_id: dept.id, month: ym, owner_name: '甲', category: '渠道', task: '接入新渠道', goal: '新增 2 家', completion_rate: 40, status: '风险', quarter: 'Q4', year: 2026 });
    const tasks = await runTool('query_monthly_work', { month: ym }, allReq());
    assert.equal(tasks.ok, true);
    assert.equal(tasks.data.items[0].task, '接入新渠道');
    await Achievement.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, owner_name: '甲', achievement_type: '渠道', project_name: '某渠道上线', quantified_result: '新增 GMV 300 万', completed_at: '2026-12-01' });
    const ach = await runTool('query_monthly_work', { type: 'achievement', year: 2026, quarter: 'Q4' }, allReq());
    assert.equal(ach.ok, true);
    assert.equal(ach.data.items[0].project_name, '某渠道上线');
  } finally { webSearch.isConfigured = origCfg; }
});
