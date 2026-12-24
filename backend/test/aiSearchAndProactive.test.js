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
// 出网防泄漏词表要查库：适配层单测里打桩（词表本身另有用例），默认放行
const sensitiveTerms = require('../src/services/search/sensitiveTerms');
const realLeak = sensitiveTerms.findInternalLeak;
const realNumbers = sensitiveTerms.hasSensitiveNumbers;
sensitiveTerms.findInternalLeak = async () => false;
sensitiveTerms.hasSensitiveNumbers = () => false;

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
  const keys = ['SEARCH_API_PROVIDER', 'SEARCH_API_KEY', 'SEARCH_API_KEY_EXA', 'SEARCH_API_KEY_TAVILY', 'SEARCH_API_KEY_BOCHA', 'SEARCH_API_KEY_SERPER', 'SEARCH_API_RETRIES', 'SEARCH_API_TIMEOUT_MS', 'SEARCH_API_MAX_RESULTS'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  Object.assign(process.env, env);
  return Promise.resolve()
    .then(fn)
    .finally(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
}

const tavilyRow = (n) => ({ title: `T${n}`, url: `https://tavily.example/${n}`, content: `摘要 ${n}`, published_date: null });
const exaRow = (n) => ({ title: `E${n}`, url: `https://exa.example/${n}`, text: `正文 ${n}`, publishedDate: '2026-12-01' });

test('联网检索：先每家各试一次，全部失败再重试；前一家 5xx 不影响后一家', async () => {
  await withSearchEnv({ SEARCH_API_PROVIDER: 'tavily,exa', SEARCH_API_KEY: 'k-tavily', SEARCH_API_KEY_EXA: 'k-exa' }, async () => {
    assert.deepEqual(webSearch.configStatus(), { provider: 'tavily', providers: ['tavily', 'exa'], configured: true });
    const f = stubFetch([
      jsonResponse(500, {}),               // 第 1 轮 tavily
      jsonResponse(200, { results: [exaRow(1), exaRow(2)] }), // 第 1 轮 exa
    ]);
    try {
      const rows = await webSearch.search('教育硬件 市场规模', { maxResults: 5 });
      assert.deepEqual(rows.map((r) => r.url), ['https://exa.example/1', 'https://exa.example/2']);
      assert.equal(rows[0].snippet, '正文 1');
      assert.deepEqual(f.calls.map((c) => c.host), ['api.tavily.com', 'api.exa.ai'], 'tavily 失败后立刻换 exa，而不是先重试 tavily');
      assert.equal(f.calls[1].body.numResults, 5);
      assert.equal(f.calls[1].body.contents.text.maxCharacters, 800);
    } finally { f.restore(); }

    // 两家都失败 → 第 2 轮各重试一次
    const f2 = stubFetch([
      jsonResponse(500, {}), jsonResponse(503, {}),
      jsonResponse(500, {}), jsonResponse(200, { results: [exaRow(3)] }),
    ]);
    try {
      const rows = await webSearch.search('教育硬件 市场规模', { maxResults: 5 });
      assert.deepEqual(rows.map((r) => r.url), ['https://exa.example/3']);
      assert.deepEqual(f2.calls.map((c) => c.host), ['api.tavily.com', 'api.exa.ai', 'api.tavily.com', 'api.exa.ai']);
    } finally { f2.restore(); }
  });
});

test('联网检索：超时不会让第一家吃光预算，后面的供应商仍有机会', async () => {
  await withSearchEnv({
    SEARCH_API_PROVIDER: 'tavily,exa,bocha', SEARCH_API_KEY: 'k-tavily', SEARCH_API_KEY_EXA: 'k-exa', SEARCH_API_KEY_BOCHA: 'k-bocha',
    SEARCH_API_TIMEOUT_MS: '5000', SEARCH_API_BUDGET_MS: '9000',
  }, async () => {
    const started = [];
    const orig = global.fetch;
    global.fetch = async (url, init) => {
      const host = new URL(url).host;
      const signal = init.signal;
      started.push(host);
      if (host === 'api.tavily.com') {
        // 模拟挂起：等适配层的 AbortController 掐掉（不响应信号的话会一直挂到预算用尽）
        await new Promise((_, reject) => {
          const timer = setTimeout(() => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); }, 30000);
          signal.addEventListener('abort', () => { clearTimeout(timer); const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
        });
      }
      if (host === 'api.exa.ai') return jsonResponse(200, { results: [] });
      return jsonResponse(200, { data: { webPages: { value: [{ name: 'B', url: 'https://bocha.example/1', summary: '摘要', datePublished: null }] } } });
    };
    try {
      const t = Date.now();
      const rows = await webSearch.search('竞品动态', { maxResults: 3, timeoutMs: 5000, budgetMs: 9000 });
      assert.deepEqual(rows.map((r) => r.url), ['https://bocha.example/1']);
      assert.ok(started.includes('api.exa.ai') && started.includes('api.bochaai.com'), '后两家都被尝试过');
      assert.ok(Date.now() - t < 9000, '总耗时受预算约束');
    } finally { global.fetch = orig; }
  });
});

test('联网检索：4xx 不重试；空结果换下一家；HTTP 200 的业务错误 / 非 JSON / 缺结果字段都算失败', async () => {
  await withSearchEnv({
    SEARCH_API_PROVIDER: 'tavily,exa,bocha,serper', SEARCH_API_KEY: 'k-tavily', SEARCH_API_KEY_EXA: 'k-exa', SEARCH_API_KEY_BOCHA: 'k-bocha', SEARCH_API_KEY_SERPER: 'k-serper',
  }, async () => {
    const f = stubFetch([
      jsonResponse(401, { error: 'bad key' }),                          // tavily：4xx，不再尝试
      jsonResponse(200, { results: [] }),                               // exa：正常空结果，不再尝试
      jsonResponse(200, { code: 403, msg: '余额不足', data: null }),    // bocha：HTTP 200 的业务错误
      { status: 200, ok: true, text: async () => '<html>502</html>' }, // serper：非 JSON
    ]);
    try {
      // exa 正常应答过（没有结果）→ 算「查不到」，不算「不可用」
      assert.deepEqual(await webSearch.search('行业动态', { maxResults: 3 }), []);
      assert.deepEqual(f.calls.map((c) => c.host), ['api.tavily.com', 'api.exa.ai', 'api.bochaai.com', 'google.serper.dev', 'google.serper.dev'],
        '4xx（含 HTTP 200 的业务错误）与空结果不重试；非 JSON 再试一次');
    } finally { f.restore(); }

    // 四家全部失败 → 不可用
    const f2 = stubFetch([
      jsonResponse(401, {}),                                            // tavily 4xx
      { status: 200, ok: true, text: async () => '<html>502</html>' }, // exa 非 JSON
      jsonResponse(200, { code: 429, msg: '限流', data: null }),        // bocha 业务限流
      jsonResponse(200, { message: 'quota exceeded' }),                 // serper 缺结果字段
      { status: 200, ok: true, text: async () => '<html>502</html>' },
      jsonResponse(200, { code: 429, msg: '限流', data: null }),
      jsonResponse(200, { message: 'quota exceeded' }),
    ]);
    try {
      await assert.rejects(() => webSearch.search('行业动态', { maxResults: 3 }), (e) => e.code === 'SEARCH_UNAVAILABLE');
      assert.equal(f2.calls.length, 7, '4xx 一次；其余三家各 2 次');
    } finally { f2.restore(); }
  });
});

test('联网检索：超时 / 网络错误按重试处理；全部失败抛 SEARCH_UNAVAILABLE；key 只归配置里的第一家', async () => {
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
  // 第一家名字拼错：通用 key 不会错发给第二家
  await withSearchEnv({ SEARCH_API_PROVIDER: 'tavliy,exa', SEARCH_API_KEY: 'k-tavily' }, async () => {
    assert.deepEqual(webSearch.configStatus().providers, []);
    assert.equal(webSearch.isConfigured(), false);
  });
  // 配置为空 / 非数字：回退默认值，不产生 NaN
  await withSearchEnv({ SEARCH_API_PROVIDER: 'tavily', SEARCH_API_KEY: 'k', SEARCH_API_RETRIES: '', SEARCH_API_TIMEOUT_MS: 'abc', SEARCH_API_MAX_RESULTS: 'x' }, async () => {
    const f = stubFetch([jsonResponse(200, { results: [tavilyRow(1)] })]);
    try {
      const rows = await webSearch.search('行业动态');
      assert.equal(rows.length, 1);
    } finally { f.restore(); }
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

test('项目体检 / 周度洞察：落库的是实际服务模型（兜底时不是请求的模型）', async () => {
  await sequelize.sync({ force: true });
  const llm = require('../src/ai/services/aiLLMProvider');
  const origAvail = llm.isAvailable;
  const origChat = llm.chatJSON;
  llm.isAvailable = () => true;
  llm.chatJSON = async (opts) => {
    opts.onServed('cn/fallback-model');
    if (opts.taskType === 'project_health_check') return { root_cause: '法务审批卡住合同', confidence: '中', suggestions: [] };
    return { headline: '本周预测小幅上调', attribution_chain: [], actions: [], last_week_followup: '无上周行动' };
  };
  try {
    const p = await seedProjects();
    const svc = require('../src/services/projectHealthCheckService');
    const row = await svc.runCheck(p.risky, { scope: { type: 'all' }, trigger: 'manual' });
    assert.equal(row.generated_by, 'ai');
    assert.equal(row.model, 'cn/fallback-model');
    // 定时批量体检不喂相似项目：结论里没有别的项目，部门 / 本人账号都看得到
    const cronRow = await svc.runCheck(p.risky, { scope: { type: 'all' }, trigger: 'cron' });
    assert.deepEqual(JSON.parse(cronRow.result_json).context_project_ids, [p.risky.id]);
    assert.deepEqual(JSON.parse(row.result_json).context_project_ids.slice().sort((x, y) => x - y), [p.risky.id, p.stale.id, p.fresh.id, p.unchecked.id, p.done.id].sort((x, y) => x - y), '手动体检记录推理用到的全部项目');
    const insight = await require('../src/services/weeklyInsightService').generate();
    assert.equal(insight.generated_by, 'ai');
    assert.equal(insight.model, 'cn/fallback-model');
  } finally { llm.isAvailable = origAvail; llm.chatJSON = origChat; }
});

test('项目体检批量：风险 / 阻塞优先于停滞；没变化的项目不重复体检', async () => {
  await sequelize.sync({ force: true });
  const llm = require('../src/ai/services/aiLLMProvider');
  const origAvail = llm.isAvailable;
  const origChat = llm.chatJSON;
  // 走 AI 版：只有 AI 版的定时体检才计入「无变更跳过」（规则版下周会重跑，模型恢复后能补上 AI 体检）
  llm.isAvailable = () => true;
  llm.chatJSON = async () => ({ root_cause: '法务审批卡住合同', confidence: '中', suggestions: [] });
  try {
    const svc = require('../src/services/projectHealthCheckService');
    const { quarter, year } = periodAt(new Date());
    const dept = await Department.create({ name: '优先级测试部门' });
    const mk = (name, status) => Project.create({ dept_id: dept.id, type: '渠道', name, owner_name: '负责人', quarter, year, status });
    const staleIds = [];
    for (const n of ['停滞甲', '停滞乙', '停滞丙']) {
      const p = await mk(n, '进行中');
      await sequelize.query('UPDATE projects SET updated_at = ? WHERE id = ?', { replacements: [new Date(Date.now() - 40 * 86400000), p.id] });
      staleIds.push(p.id);
    }
    const risk = await mk('高编号风险项目', '风险'); // id 最大：按 id 截断会被饿死
    const first = await svc.runWeeklyBatch({ max: 2 });
    const checked = (await ProjectHealthCheck.findAll({ where: { trigger: 'cron' }, attributes: ['project_id'], raw: true })).map((r) => r.project_id);
    assert.equal(first.total, 2);
    assert.equal(first.risky, 2);
    assert.ok(checked.includes(risk.id), '风险项目优先于更早的停滞项目');
    assert.equal(checked.filter((id) => staleIds.includes(id)).length, 1);

    // 再跑一次：已体检的风险 / 停滞项目输入没变，不重复体检；剩下两个没体检过的补上
    const second = await svc.runWeeklyBatch({ max: 10 });
    assert.equal(second.total, 2);
    assert.equal(second.risky, 2, '补上的两个都是停滞项目');
    assert.equal(second.unchanged_skipped, 2);
    const all = (await ProjectHealthCheck.findAll({ where: { trigger: 'cron' }, attributes: ['project_id'], raw: true })).map((r) => r.project_id);
    assert.equal(all.length, 4);
    assert.deepEqual(all.sort((a, b) => a - b), [risk.id, ...staleIds].sort((a, b) => a - b));

    // 规则版体检（模型不可用）不计入跳过：下周模型恢复，同一个没变的项目会补上 AI 体检
    await ProjectHealthCheck.destroy({ where: { trigger: 'cron' } });
    llm.isAvailable = () => false;
    const ruleRun = await svc.runWeeklyBatch({ max: 10 });
    assert.equal(ruleRun.total, 4);
    assert.equal(ruleRun.unchanged_skipped, 0);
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

    // 周五 18:45 生成 → 周一 10:00 只有 63 小时：必须能检出
    await WeeklyInsight.create({
      week_start: '2026-12-21', week_end: '2026-12-27', status: 'pending', generated_by: 'ai', result_json: '{"headline":"y"}',
      created_at: new Date(Date.now() - 63 * 3600 * 1000),
    });
    // 已完成项目的商机：台账里处理不了，不该一直告警
    const doneProject = await Project.create({ dept_id: dept.id, type: '渠道', name: '已完成项目', owner_name: '乙', quarter: 'Q4', year: 2026, status: '完成' });
    await ProjectOpportunity.create({
      project_id: doneProject.id, dept_id: dept.id, opportunity_type: 'partner', source_type: 'web', title: '完结项目的老线索',
      confidence: 'medium', status: 'new', dedupe_hash: 'remind-3', found_at: new Date(Date.now() - 30 * 86400000),
    });

    const r = await _internal.remindPending();
    assert.equal(r.pending, 2);
    assert.equal(r.untouched, 1, '已完成项目的商机不计入');
    assert.equal(r.sent, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].detail, /周度经营洞察 2 期待确认/);
    assert.match(sent[0].detail, /商机 1 条超过 14 天未处理/);

    assert.equal(await _internal.remindPending(), null, '节流窗口内不重复告警');
    assert.equal(sent.length, 1);

    // 发送失败：不算提醒过，窗口缩短到 5 分钟并抛错，让 safeCron 记 failed 并自动重试
    await _internal.remindThrottle.setWindow('pending', 0, 'failed'); // 窗口立即到期，避免同毫秒时序抖动
    alerts.notifyAdmin = async () => false;
    await assert.rejects(() => _internal.remindPending(), /发送失败/);
    assert.equal(sent.length, 1, '发送失败时不重复外发');
    assert.equal(await _internal.remindPending(), null, '失败后进入 5 分钟退避，不刷屏');
  } finally { alerts.notifyAdmin = origNotify; }
});

test('联网检索：适配层出网前自己也会过一遍防泄漏（命中内部名称 / 金额 / 词表读不到都拒绝出网）', async () => {
  await withSearchEnv({ SEARCH_API_PROVIDER: 'tavily', SEARCH_API_KEY: 'k' }, async () => {
    const f = stubFetch([jsonResponse(200, { results: [tavilyRow(1)] }), jsonResponse(200, { results: [tavilyRow(2)] })]);
    try {
      sensitiveTerms.findInternalLeak = async () => true;
      await assert.rejects(() => webSearch.search('某内部项目'), (e) => e.code === 'SEARCH_BLOCKED' && /内部名称/.test(e.message));
      sensitiveTerms.findInternalLeak = async () => false;
      sensitiveTerms.hasSensitiveNumbers = () => true;
      await assert.rejects(() => webSearch.search('GMV 3500万'), (e) => e.code === 'SEARCH_BLOCKED' && /金额/.test(e.message));
      sensitiveTerms.hasSensitiveNumbers = () => false;
      sensitiveTerms.findInternalLeak = async () => { throw new Error('db down'); };
      await assert.rejects(() => webSearch.search('行业动态'), (e) => e.code === 'SEARCH_BLOCKED' && /词表/.test(e.message));
      assert.equal(f.calls.length, 0, '被拦的查询一次也不得出网');
    } finally {
      sensitiveTerms.findInternalLeak = realLeak;
      sensitiveTerms.hasSensitiveNumbers = realNumbers;
      f.restore();
    }
  });
});

test('出网防泄漏词表：全库名称、英文整词、金额与编号、失败关闭', async () => {
  await sequelize.sync({ force: true });
  sensitiveTerms.resetCache();
  const dept = await Department.create({ name: '词表部门' });
  await Project.create({ dept_id: dept.id, type: '渠道', name: '【二期】星云渠道拓展计划', owner_name: '张三/李四', quarter: 'Q4', year: 2026, status: '进行中' });
  await Project.create({ dept_id: dept.id, type: '渠道', name: 'Echo', owner_name: 'Alice', quarter: 'Q4', year: 2026, status: '进行中' });
  const { User } = require('../src/models');
  await User.create({ username: 'kevin.chen', name: '陈凯文', role: 'dept_staff', password_hash: 'x', status: 'active' });
  const leak = (q) => sensitiveTerms.findInternalLeak(q);
  try {
    for (const q of ['星云渠道拓展计划 进展', '星云渠道拓展计划（二期）', '星云 渠道拓展计划', '星云渠道拓展', '张三', '李四 负责', 'Echo Q4', 'echo, market', 'Alice 2026', 'kevin.chen', '陈凯文', '有道Echo进展', 'Alice负责的渠道', '词表部门']) {
      assert.equal(await leak(q), true, q);
    }
    for (const q of ['leopard 生态', 'algorithm 教育', '教育硬件 市场规模 2026', 'Q4 行业报告']) {
      assert.equal(await leak(q), false, q);
    }
    for (const q of ['GMV 3500万', '实收 12,345 元', '订单 20261223', '单价 1,999', '退款 350.5万', '¥850', '350w', '预算 350k']) {
      assert.equal(sensitiveTerms.hasSensitiveNumbers(q), true, q);
    }
    for (const q of ['2026 年教育硬件市场', 'iPhone 17 销量', 'Q4 行业报告', '增长 20%']) {
      assert.equal(sensitiveTerms.hasSensitiveNumbers(q), false, q);
    }
    // 词表读不到 → 抛错，由调用方拒绝出网
    const { Project: P } = require('../src/models');
    const orig = P.findAll;
    P.findAll = async () => { throw new Error('db down'); };
    sensitiveTerms.resetCache();
    await assert.rejects(() => leak('任何词'));
    P.findAll = orig;
  } finally { sensitiveTerms.resetCache(); }
});

test.after(async () => {
  sensitiveTerms.findInternalLeak = realLeak;
  sensitiveTerms.hasSensitiveNumbers = realNumbers;
  await sequelize.close();
});
