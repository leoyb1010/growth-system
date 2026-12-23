/**
 * 2026-10 主动能力升级 —— 纯函数单测（不碰数据库）
 *  · aiSchemas：日期/枚举/负责人引用校验，关键字段缺失回落
 *  · parseStructuredJSON：normalizer 返回 null → fallback
 *  · 周报结论：越界（提利润）/ 空输出 → 规则版
 *  · Agent 意图：三个新意图的正则；正则兜不住时模型分类，模型失败保持原行为
 *  · 商机雷达：分类别检索词、时间档
 *  · 日报降噪：suppressReason / ownerView
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const schemas = require('../src/ai/utils/aiSchemas');
const { parseStructuredJSON } = require('../src/ai/utils/aiOutputParser');

test('normalizeDate 只收真实存在的 YYYY-MM-DD', () => {
  assert.equal(schemas.normalizeDate('2026-10-31'), '2026-10-31');
  assert.equal(schemas.normalizeDate('2026-02-30'), null);
  assert.equal(schemas.normalizeDate('2026/10/31'), null);
  assert.equal(schemas.normalizeDate('下周五'), null);
  assert.equal(schemas.normalizeDate(null), null);
  assert.equal(schemas.normalizeDate('1999-01-01'), null);
});

test('体检规范化：负责人必须来自候选名单，日期非法置空，多余字段丢弃，根因缺失回落', () => {
  const out = schemas.normalizeHealthCheck({
    root_cause: '合同卡在法务审批，下一步未落到人',
    followthrough: { fulfilled: false, note: '上周说的对接未发生', last_next_action: '模型自己编的' },
    extension: { next_steps: ['推法务'], knock_on: ['Q4 收入延后'], dependencies: ['法务'], risks: ['预算冻结'], extra: ['x'] },
    gap_contribution: { amount_wan: '30', note: '目标写了 30 万' },
    suggestions: [
      { title: '周三前约法务过合同', owner_user_id: 7, due_date: '2026-10-15' },
      { title: '编造负责人', owner_user_id: 999, due_date: '2026-13-01' },
      { title: '' },
    ],
    confidence: 'high',
    hacked: true,
  }, { candidateOwners: [{ id: 7, name: '张三' }], lastNextAction: '上周的下一步' });
  assert.equal(out.confidence, '高');
  assert.equal(out.followthrough.last_next_action, '上周的下一步', '上周下一步以输入为准，不采信模型复述');
  assert.equal(out.followthrough.fulfilled, false);
  assert.equal(out.gap_contribution.amount_wan, 30);
  assert.equal(out.suggestions.length, 2);
  assert.deepEqual(out.suggestions[0], { title: '周三前约法务过合同', owner_user_id: 7, owner_name: '张三', due_date: '2026-10-15' });
  assert.equal(out.suggestions[1].owner_user_id, null);
  assert.equal(out.suggestions[1].due_date, null);
  assert.equal(out.hacked, undefined);
  assert.equal(out.extension.extra, undefined);
  assert.equal(schemas.normalizeHealthCheck({ root_cause: '' }), null);
  assert.equal(schemas.normalizeHealthCheck('not an object'), null);
});

test('周度洞察规范化：缺结论/归因/行动任一即不合格；行动最多 3 条', () => {
  const base = {
    headline: '运营组 GMV 预测下修',
    attribution_chain: [{ level: 'department', subject: '运营组', finding: '新签下滑', evidence: '7 日 -12%' }],
    actions: [1, 2, 3, 4].map((i) => ({ title: `动作${i}`, owner_user_id: 5, priority: 'urgent' })),
  };
  const ok = schemas.normalizeWeeklyInsight(base, { candidateOwners: [{ id: 5, name: '袁博' }] });
  assert.equal(ok.actions.length, 3);
  assert.equal(ok.actions[0].owner_name, '袁博');
  assert.equal(schemas.normalizeWeeklyInsight({ ...base, actions: [] }), null);
  assert.equal(schemas.normalizeWeeklyInsight({ ...base, attribution_chain: [] }), null);
});

test('意图规范化：越界意图不合格', () => {
  assert.deepEqual(schemas.normalizeIntent({ intent: 'project_diagnose', project_hint: '鸿蒙' }), { intent: 'project_diagnose', project_hint: '鸿蒙' });
  assert.equal(schemas.normalizeIntent({ intent: 'drop_table' }), null);
});

test('parseStructuredJSON：normalizer 返回 null 或抛错 → fallback；无 normalizer 保持旧行为', () => {
  const fb = { fallback: true };
  assert.deepEqual(parseStructuredJSON('{"a":1}', fb), { a: 1 });
  assert.deepEqual(parseStructuredJSON('{"a":1}', fb, () => null), fb);
  assert.deepEqual(parseStructuredJSON('{"a":1}', fb, () => { throw new Error('x'); }), fb);
  assert.deepEqual(parseStructuredJSON('{"a":1}', fb, (o) => ({ b: o.a })), { b: 1 });
  assert.deepEqual(parseStructuredJSON('not json', fb, () => ({ never: true })), fb);
});

test('旧版项目诊断：模型给的 owner_id 一律置空（提示词里没有 ID），日期非法置空', () => {
  const out = schemas.normalizeProjectDiagnosis({
    headline: '需关注',
    recommended_actions: [{ title: 'a', owner_id: 3, due_date: '2026-02-31', priority: 'weird' }],
    risk_candidates: [{ title: 'r', owner_id: 9, risk_level: 'boom' }],
  });
  assert.equal(out.recommended_actions[0].owner_id, null);
  assert.equal(out.recommended_actions[0].due_date, null);
  assert.equal(out.recommended_actions[0].priority, 'medium');
  assert.equal(out.risk_candidates[0].owner_id, null);
  assert.equal(out.risk_candidates[0].risk_level, 'medium');
});

test('周报结论：提及利润 / 空输出 / 过短 → 规则版；正常输出清洗 markdown', async () => {
  const llmPath = require.resolve('../src/ai/services/aiLLMProvider');
  const llm = require(llmPath);
  const orig = { isAvailable: llm.isAvailable, chatText: llm.chatText };
  const { _internal } = require('../src/services/weeklyReportService');
  const dept = { total_gmv: { actual: 100, rate: 50, wow_actual_delta: 5 }, departments: [], time_progress: 60 };
  try {
    llm.isAvailable = () => true;
    let captured = null;
    llm.chatText = async (opts) => { captured = opts; return '本周 GMV 稳步增长，净利润也不错，继续保持节奏。'; };
    const bad = await _internal.generateAIConclusion(dept, [], [], {});
    assert.equal(bad.source, 'rule');
    assert.equal(bad.rejected, 'forbidden_profit');
    assert.equal(captured.maxTokens, 1200, '结论调用必须带 maxTokens');
    assert.equal(captured.reasoningEffort, 'none');

    llm.chatText = async () => '';
    assert.equal((await _internal.generateAIConclusion(dept, [], [], {})).source, 'rule');

    llm.chatText = async (opts) => { captured = opts; return '**本周部门 GMV 合计 100 万**，较上周增加 5 万，节奏稳定，下周继续推进重点项目。'; };
    const extra = { forecast: { p50: 9800, target: 12000, gap: 2200, prob_pct: 40 }, lastConclusion: '上周说要推鸿蒙', commitmentReview: { total: 2, fulfilled: 1, items: [{ name: 'A', delivered: true }, { name: 'B', delivered: false }] } };
    const good = await _internal.generateAIConclusion(dept, [], [], {}, extra);
    assert.equal(good.source, 'ai');
    assert.ok(!good.text.includes('**'), 'markdown 标记必须清掉');
    assert.match(captured.userPrompt, /P50 9800/);
    assert.match(captured.userPrompt, /未见进展：B/);
  } finally {
    llm.isAvailable = orig.isAvailable; llm.chatText = orig.chatText;
  }
});

test('承诺→兑现：上周的下周重点 × 本周进展清单', () => {
  const { buildCommitmentReview } = require('../src/services/weeklyCommitmentService');
  const r = buildCommitmentReview({ next_week_key_work: [{ id: 1, name: 'A', next_week_focus: '签合同', progress_pct: 30 }, { id: 2, name: 'B', next_week_focus: '上线' }] }, [{ id: 1, progress_pct: 50, status: '进行中' }]);
  assert.equal(r.total, 2);
  assert.equal(r.fulfilled, 1);
  assert.deepEqual(r.items.map((i) => i.delivered), [true, false]);
  assert.equal(r.items[0].progress_to, 50);
  assert.equal(buildCommitmentReview({}, []), null);
});

test('Agent 意图：诊断 / 找商机 / 本周风险走正则；报进展仍是项目更新', () => {
  const { parseIntent } = require('../src/services/agentIntentService');
  const d = parseIntent('帮我诊断一下鸿蒙运营相关项目');
  assert.equal(d.intent, 'project.diagnose');
  assert.match(d.targetHint, /鸿蒙运营相关/);
  const o = parseIntent('给智考通电商找找商机');
  assert.equal(o.intent, 'opportunity.search');
  assert.match(o.targetHint, /智考通电商/);
  assert.equal(parseIntent('本周有什么风险').intent, 'risk.weekly');
  assert.equal(parseIntent('查一下本周风险项目有哪些').intent, 'risk.weekly');
  const u = parseIntent('ASO项目进度到 60%，下一步对账');
  assert.equal(u.intent, 'project.quick_update');
  assert.equal(u.matchedBy, 'regex');
  assert.equal(parseIntent('帮我创建行动项：明天交材料').intent, 'action_item.create');
});

test('Agent 意图：正则兜不住时交给模型分类；模型不可用/失败保持旧行为（项目更新）', async () => {
  const { resolveIntent, parseIntent } = require('../src/services/agentIntentService');
  const vague = '鸿蒙那边情况怎么样了';
  assert.equal(parseIntent(vague).matchedBy, 'default');
  let seen = null;
  const fake = { isAvailable: () => true, chatJSON: async (o) => { seen = o; return o.normalize({ intent: 'project_diagnose', project_hint: '鸿蒙' }); } };
  const r = await resolveIntent(vague, { llm: fake });
  assert.equal(r.intent, 'project.diagnose');
  assert.equal(r.targetHint, '鸿蒙');
  assert.equal(seen.reasoningEffort, 'none');
  assert.equal(seen.taskType, 'agent_intent');
  const down = await resolveIntent(vague, { llm: { isAvailable: () => false } });
  assert.equal(down.intent, 'project.quick_update');
  const boom = await resolveIntent(vague, { llm: { isAvailable: () => true, chatJSON: async () => { throw new Error('timeout'); } } });
  assert.equal(boom.intent, 'project.quick_update');
  // 正则命中的不问模型
  let asked = false;
  await resolveIntent('诊断一下鸿蒙', { llm: { isAvailable: () => true, chatJSON: async () => { asked = true; return null; } } });
  assert.equal(asked, false);
});

test('商机雷达二期：按类别拆检索词；时间档按天数向上取', () => {
  const { buildQueries } = require('../src/services/opportunitySearchService');
  const qs = buildQueries({ name: '玄鸟广告（鸿蒙校园）', type: '新客拓展', goal: '拿到鸿蒙校园推广预算 30 万' });
  assert.deepEqual(qs.map((q) => q.category), ['partner', 'channel', 'policy', 'rival']);
  assert.ok(qs.every((q) => q.q.length <= 80));
  assert.ok(qs.every((q) => !q.q.includes('玄鸟广告') && !q.q.includes('鸿蒙校园') && !/\d/.test(q.q)), '项目名与目标数字不进检索词');
  const { _internal } = require('../src/services/search/webSearchAdapter');
  assert.equal(_internal.timeRangeOf(1), 'day');
  assert.equal(_internal.timeRangeOf(7), 'week');
  assert.equal(_internal.timeRangeOf(30), 'month');
  assert.equal(_internal.timeRangeOf(45), 'year');
});

test('日报降噪：渠道账号无信号不发；名下无事不发；未订阅无信号不发；有信号/订阅/公司级负责人照发', () => {
  const { _internal } = require('../src/services/workReminderService');
  const rep = (signalCount, blockCount) => ({ signalCount, blockCount });
  const channel = { id: 8, role: 'cps_channel_user', username: 'zhijian' };
  const viewer = { id: 16, role: 'cps_channel_viewer', username: 'ray' };
  const staff = { id: 11, role: 'dept_staff', username: 'suzehong' };
  assert.equal(_internal.suppressReason(channel, rep(0, 2)), 'channel_no_signal');
  assert.equal(_internal.suppressReason(viewer, rep(0, 0)), 'channel_no_signal');
  assert.equal(_internal.suppressReason(channel, rep(1, 1)), null, '渠道有本渠道预警照发');
  assert.equal(_internal.suppressReason(staff, rep(0, 0)), 'nothing_owned');
  assert.equal(_internal.suppressReason(staff, rep(0, 3)), 'no_signal');
  assert.equal(_internal.suppressReason(staff, rep(0, 3), { daily_summary_opt_in: true }), null);
  assert.equal(_internal.suppressReason(staff, rep(2, 3)), null);
  const target = { id: 5, role: 'admin', username: process.env.GROWTH_PUSH_TARGET_USERNAME || 'yuanbo' };
  assert.equal(_internal.suppressReason(target, rep(0, 2)), null, '公司级负责人每天都收');
});

test('日报视角：非推送目标的管理员按其实际负责的业务出日报，不再给全公司视角', () => {
  const { _internal } = require('../src/services/workReminderService');
  const target = { id: 5, role: 'admin', username: process.env.GROWTH_PUSH_TARGET_USERNAME || 'yuanbo' };
  const iris = { id: 3, role: 'admin', username: 'Iris', cps_role: 'admin', dept_id: 2 };
  assert.equal(_internal.ownerView(target).role, 'admin');
  const v = _internal.ownerView(iris);
  assert.equal(v.role, 'dept_staff');
  assert.equal(v.cps_role, 'admin', 'CPS 负责人身份保留');
  assert.equal(v.admin_account, true);
});
