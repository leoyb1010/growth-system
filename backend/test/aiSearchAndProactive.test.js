/**
 * 联网检索畅通保障 + 主动分析（体检 / 洞察 / 闭环提醒）回归
 * ------------------------------------------------------------------
 *  · webSearchAdapter：多供应商按顺序切换、单供应商重试、4xx 不重试、总预算、全部失败告警
 *  · 项目体检批量：风险 / 停滞项目必检，其余进行中项目补检，总数受上限约束
 *  · 体检与洞察走思考模型（AI_ASSISTANT_MODEL + AI_PROACTIVE_REASONING_EFFORT）
 *  · 闭环提醒：洞察待确认 / 商机长期未处理时告警管理员，节流窗口内不重复
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.SEARCH_API_RETRIES = '1';
process.env.SEARCH_API_TIMEOUT_MS = '500';
process.env.SEARCH_API_BUDGET_MS = '2000';
delete process.env.AUDIT_MODE;

const { sequelize, Department, Project, ProjectHealthCheck, ProjectOpportunity, WeeklyInsight } = require('../src/models');
const webSearch = require('../src/services/search/webSearchAdapter');

function jsonResponse(status, body) {
  return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body) };
}

/** 桩 fetch：按调用顺序返回预设响应（函数 = 自定义行为），并记录每次请求的 URL */
function stubFetch(plan) {
  const calls = [];
  const orig = global.fetch;
  global.fetch = async (url, init) => {
    const host = new URL(url).host;
    calls.push({ host, body: JSON.parse(init.body) });
    const next = plan.shift();
    if (next === undefined) throw new Error(`unexpected fetch to ${host}`);
    if (typeof next === 'function') return next();
    return next;
  };
  return { calls, restore: () => { global.fetch = orig; } };
}

function withSearchEnv(env, fn) {
  const keys = ['SEARCH_API_PROVIDER', 'SEARCH_API_KEY', 'SEARCH_API_KEY_EXA', 'SEARCH_API_KEY_TAVILY', 'SEARCH_API_KEY_BOCHA'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, env);
  return Promise.resolve()
    .then(fn)
    .finally(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
}

const tavilyRow = (n) => ({ title: `T${n}`, url: `https://tavily.example/${n}`, content: `摘要 ${n}`, published_date: null });
const exaRow = (n) => ({ title: `E${n}`, url: `https://exa.example/${n}`, text: `正文 ${n}`, publishedDate: '2026-12-01' });

test('联网检索：前一个供应商 5xx → 重试一次 → 换下一个供应商成功', async () => {
  await withSearchEnv({ SEARCH_API_PROVIDER: 'tavily,exa', SEARCH_API_KEY: 'k-tavily', SEARCH_API_KEY_EXA: 'k-exa' }, async () => {
    assert.deepEqual(webSearch.configStatus(), { provider: 'tavily', providers: ['tavily', 'exa'], configured: true });
    const f = stubFetch([
      jsonResponse(500, {}),               // tavily 第 1 次
      jsonResponse(503, {}),               // tavily 重试
      jsonResponse(200, { results: [exaRow(1), exaRow(2)] }), // exa
    ]);
    try {
      const rows = await webSearch.search('教育硬件 市场规模', { maxResults: 5 });
      assert.deepEqual(rows.map((r) => r.url), ['https://exa.example/1', 'https://exa.example/2']);
      assert.equal(rows[0].snippet, '正文 1');
      assert.equal(f.calls.length, 3);
      assert.deepEqual(f.calls.map((c) => c.host), ['api.tavily.com', 'api.tavily.com', 'api.exa.ai']);
      assert.equal(f.calls[2].body.numResults, 5);
      assert.equal(f.calls[2].body.contents.text.maxCharacters, 800);
    } finally { f.restore(); }
  });
});

test('联网检索：4xx（key / 参数问题）不重试，直接换下一个；空结果也换下一个；全部正常但无结果返回空数组', async () => {
  await withSearchEnv({
    SEARCH_API_PROVIDER: 'tavily,exa,bocha', SEARCH_API_KEY: 'k-tavily', SEARCH_API_KEY_EXA: 'k-exa', SEARCH_API_KEY_BOCHA: 'k-bocha',
  }, async () => {
    const f = stubFetch([
      jsonResponse(401, { error: 'bad key' }),
      jsonResponse(200, { results: [] }),
      jsonResponse(200, { data: { webPages: { value: [{ name: 'B1', url: 'https://bocha.example/1', summary: '摘要 B1', datePublished: null }] } } }),
    ]);
    try {
      const rows = await webSearch.search('行业动态', { maxResults: 3 });
      assert.deepEqual(rows.map((r) => r.title), ['B1']);
      assert.deepEqual(f.calls.map((c) => c.host), ['api.tavily.com', 'api.exa.ai', 'api.bochaai.com']);
    } finally { f.restore(); }
  });
  // 供应商正常应答但确实没有结果：返回空数组，不算「不可用」
  await withSearchEnv({ SEARCH_API_PROVIDER: 'tavily', SEARCH_API_KEY: 'k' }, async () => {
    const f = stubFetch([jsonResponse(200, { results: [] })]);
    try {
      assert.deepEqual(await webSearch.search('冷门词'), []);
    } finally { f.restore(); }
  });
});

test('联网检索：超时按重试处理；全部失败抛 SEARCH_UNAVAILABLE；未配置抛 SEARCH_NOT_CONFIGURED', async () => {
  await withSearchEnv({ SEARCH_API_PROVIDER: 'tavily,exa', SEARCH_API_KEY: 'k-tavily', SEARCH_API_KEY_EXA: 'k-exa' }, async () => {
    const abort = () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
    const f = stubFetch([abort, abort, abort, abort]);
    try {
      await assert.rejects(() => webSearch.search('竞品动态'), (e) => e.code === 'SEARCH_UNAVAILABLE' && /tavily/.test(e.message) && /exa/.test(e.message));
      assert.equal(f.calls.length, 4, '两个供应商各 1 次 + 1 次重试');
    } finally { f.restore(); }
  });
  await withSearchEnv({ SEARCH_API_PROVIDER: 'tavily', SEARCH_API_KEY: 'k' }, async () => {
    assert.equal(webSearch.isConfigured(), true);
  });
  await withSearchEnv({}, async () => {
    assert.equal(webSearch.isConfigured(), false);
    assert.equal(webSearch.configStatus().configured, false);
    await assert.rejects(() => webSearch.search('任何词'), (e) => e.code === 'SEARCH_NOT_CONFIGURED');
  });
  // 只有第二个供应商配了 key：链里只剩它
  await withSearchEnv({ SEARCH_API_PROVIDER: 'tavily,exa', SEARCH_API_KEY_EXA: 'k-exa' }, async () => {
    assert.deepEqual(webSearch.configStatus().providers, ['exa']);
  });
});

// ───────────────────────── 主动分析 ─────────────────────────

const { periodAt } = require('../src/utils/projectPeriod');

async function seedProjects() {
  const { quarter, year } = periodAt(new Date());
  const dept = await Department.create({ name: '主动能力测试部门' });
  const mk = (name, status, extra = {}) => Project.create({ dept_id: dept.id, type: '渠道', name, owner_name: '负责人', quarter, year, status, ...extra });
  const risky = await mk('风险项目', '风险');
  const stale = await mk('停滞项目', '进行中');
  const fresh = await mk('刚体检过', '进行中');
  const unchecked = await mk('没体检过', '合作中');
  const done = await mk('已完成', '完成');
  const old = new Date(Date.now() - 30 * 86400000);
  // Model.update 带 silent 时不会写入显式给的 updated_at；直接改库，Date 交给 Sequelize 按方言格式绑定
  await sequelize.query('UPDATE projects SET updated_at = ? WHERE id = ?', { replacements: [old, stale.id] });
  assert.ok((await Project.findByPk(stale.id)).updated_at < new Date(Date.now() - 20 * 86400000));
  // 触发方式写 manual：批量产出只认 cron，这样下面按 cron 统计时不会把这条种子算进去
  await ProjectHealthCheck.create({ project_id: fresh.id, trigger: 'manual', generated_by: 'rule', confidence: '低', result_json: '{}', created_at: new Date(Date.now() - 2 * 86400000) });
  return { dept, risky, stale, fresh, unchecked, done };
}

test('项目体检批量：风险 / 停滞必检，其余进行中补检，受上限约束', async () => {
  await sequelize.sync({ force: true });
  const llm = require('../src/ai/services/aiLLMProvider');
  const origAvail = llm.isAvailable;
  llm.isAvailable = () => false; // 走规则版，不出网
  try {
    const svc = require('../src/services/projectHealthCheckService');
    const p = await seedProjects();
    const stats = await svc.runWeeklyBatch({ max: 10 });
    assert.equal(stats.total, 3);
    assert.equal(stats.risky, 2);
    assert.equal(stats.ok, 3);
    const checked = (await ProjectHealthCheck.findAll({ where: { trigger: 'cron' }, attributes: ['project_id'], raw: true })).map((r) => r.project_id).sort((a, b) => a - b);
    assert.deepEqual(checked, [p.risky.id, p.stale.id, p.unchecked.id].sort((a, b) => a - b));

    await ProjectHealthCheck.destroy({ where: { trigger: 'cron' } });
    const capped = await svc.runWeeklyBatch({ max: 2 });
    assert.equal(capped.total, 2);
    assert.equal(capped.risky, 2);
    const again = (await ProjectHealthCheck.findAll({ where: { trigger: 'cron' }, attributes: ['project_id'], raw: true })).map((r) => r.project_id);
    assert.deepEqual(again.sort((a, b) => a - b), [p.risky.id, p.stale.id].sort((a, b) => a - b));
  } finally { llm.isAvailable = origAvail; }
});

test('项目体检 / 周度洞察：走思考模型 + 中档思考', async () => {
  await sequelize.sync({ force: true });
  const llm = require('../src/ai/services/aiLLMProvider');
  const origAvail = llm.isAvailable;
  const origChat = llm.chatJSON;
  const seen = [];
  llm.isAvailable = () => true;
  llm.chatJSON = async (opts) => { seen.push(opts); return null; }; // 返回 null → 走规则版
  try {
    const p = await seedProjects();
    const hc = require('../src/services/projectHealthCheckService');
    const row = await hc.runCheck(p.risky, { scope: { type: 'all' }, trigger: 'manual' });
    assert.equal(row.generated_by, 'rule');
    const wi = require('../src/services/weeklyInsightService');
    const insight = await wi.generate();
    assert.equal(insight.generated_by, 'rule');
    assert.equal(seen.length, 2);
    for (const o of seen) {
      assert.equal(o.model, 'cn/kimi-k3.1-pro-highspeed');
      assert.equal(o.reasoningEffort, 'medium');
      assert.equal(o.maxTokens, 4096);
    }
  } finally { llm.isAvailable = origAvail; llm.chatJSON = origChat; }
});

test('闭环提醒：洞察待确认 / 商机未处理时告警管理员，节流窗口内不重复', async () => {
  await sequelize.sync({ force: true });
  const { _internal } = require('../src/services/proactiveCronService');
  const alerts = require('../src/services/adminAlertService');
  const origNotify = alerts.notifyAdmin;
  const sent = [];
  alerts.notifyAdmin = async (key, title, detail) => { sent.push({ key, title, detail }); return true; };
  try {
    const dept = await Department.create({ name: '提醒测试部门' });
    const project = await Project.create({ dept_id: dept.id, type: '渠道', name: '提醒项目', owner_name: '甲', quarter: 'Q4', year: 2026, status: '进行中' });

    assert.equal(await _internal.remindPending(), null, '没有待处理项时不告警');
    assert.equal(sent.length, 0);

    await WeeklyInsight.create({
      week_start: '2026-11-30', week_end: '2026-12-06', status: 'pending', generated_by: 'ai', result_json: '{"headline":"x"}',
      created_at: new Date(Date.now() - 5 * 86400000),
    });
    await ProjectOpportunity.create({
      project_id: project.id, dept_id: dept.id, opportunity_type: 'partner', source_type: 'web', title: '老线索',
      confidence: 'medium', status: 'new', dedupe_hash: 'remind-1', found_at: new Date(Date.now() - 20 * 86400000),
    });
    await ProjectOpportunity.create({
      project_id: project.id, dept_id: dept.id, opportunity_type: 'partner', source_type: 'web', title: '新线索',
      confidence: 'medium', status: 'new', dedupe_hash: 'remind-2', found_at: new Date(),
    });

    const r = await _internal.remindPending();
    assert.deepEqual(r, { pending: 1, untouched: 1 });
    assert.equal(sent.length, 1);
    assert.match(sent[0].detail, /周度经营洞察 1 期待确认/);
    assert.match(sent[0].detail, /商机 1 条超过 14 天未处理/);

    assert.equal(await _internal.remindPending(), null, '节流窗口内不重复告警');
    assert.equal(sent.length, 1);
  } finally { alerts.notifyAdmin = origNotify; }
});

test.after(async () => { await sequelize.close(); });
