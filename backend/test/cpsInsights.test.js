/**
 * CPS 活系统一期 · AI 每日分析员
 * ------------------------------------------------------------------
 * 覆盖：结构 schema、逐条校验（枚举/编号/数字落地）、金额只能来自计算器、指纹去重（持续 N 天）、
 * LLM 失败降级为规则版、到期待复盘提醒、只写三张新表（业务表只读）、cron 四段互不连坐、早报合并成一条。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const models = require('../src/models');
const { sequelize, CpsChannel, CpsProduct, CpsDailyMetric, CpsInsight, CpsDailyBrief, CpsAction, CpsIntelFeed } = models;
const pushTargetService = require('../src/services/pushTargetService');
const adminAlertService = require('../src/services/adminAlertService');

const sent = [];
const adminNotes = [];
pushTargetService.notifyTarget = async (payload) => { sent.push(payload); return { inapp: 1, popo: 1 }; };
pushTargetService.resolveTargetUserId = async () => 1;
adminAlertService.notifyAdmin = async (code, title, detail) => { adminNotes.push({ code, title, detail }); return true; };

const insightService = require('../src/services/cpsInsightService');
const { validateItems, groundBrief, mergeItems, fingerprintOf } = insightService._internal;
const { schemaFor } = require('../src/ai/utils/aiZodSchemas');

const DATE = '2026-10-15';
const daysIn = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm, 0)).getUTCDate(); };
const dayList = (from, to) => {
  const out = []; const d = new Date(`${from}T00:00:00Z`); const end = new Date(`${to}T00:00:00Z`);
  while (d <= end) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
};

function row(date, channelId, productId, ns, rc) {
  const price = 49.9;
  const nr = Math.round(ns * 0.13);
  const asr = Math.round((ns + rc) * 0.02);
  return {
    stat_date: date, channel_id: channelId, product_id: productId,
    new_sign_count: ns, new_refund_count: nr, new_terminate_count: Math.round(ns * 0.1), renewal_count: rc,
    renewal_refund_count: 0, after_sale_refund_count: asr, unit_price: price,
    new_sign_amount: ns * price, new_refund_amount: nr * price,
    renewal_amount: rc * 41.4, renewal_refund_amount: 0,
    actual_count: ns + rc - asr, actual_amount: ns * price + rc * 41.4 - asr * price,
    effective_amount: ns * price + rc * 41.4 - asr * price,
  };
}

let chA; let chB; let pr;
test.before(async () => {
  await sequelize.sync({ force: true });
  chA = await CpsChannel.create({ code: 'sdgb', name: '山东谷本', status: 'active' });
  chB = await CpsChannel.create({ code: 'szzj', name: '深圳指尖', status: 'active' });
  pr = await CpsProduct.create({ code: 'echo', name: 'Echo会员', unit_price: 49.9, status: 'active' });
  const rows = [];
  for (const d of dayList('2026-04-01', DATE)) {
    rows.push(row(d, chA.id, pr.id, 1500, 5000));
    // 深圳指尖：08-08 起新签归零（续费池照收、按天衰减）
    const off = d >= '2026-08-08';
    rows.push(row(d, chB.id, pr.id, off ? 0 : 900, off ? 3000 : 3500));
  }
  await CpsDailyMetric.bulkCreate(rows);
});
test.after(async () => { await sequelize.close(); });

/* ----------------------------- 纯函数 ----------------------------- */

test('schema：缺 brief.headline 不过；结构对就过（条目级再逐条核）', () => {
  const s = schemaFor('cps_daily_analyst');
  assert.ok(s, '必须注册 cps_daily_analyst schema');
  assert.equal(s.safeParse({ items: [] }).success, false);
  assert.equal(s.safeParse({ brief: { headline: '' }, items: [] }).success, false);
  assert.equal(s.safeParse({ brief: { headline: '今日新签回暖' }, items: [{ type: 'problem' }] }).success, true);
});

test('逐条校验：枚举/编号/数字对不上的整条丢弃；金额只继承候选，模型自己写的金额被忽略', () => {
  const contextText = JSON.stringify({ a: 913.5, b: 89, c: 5783225, d: '常态 914' });
  const cand = { ref: 'C1', key: 'persist:new_sign:ch:2', type: 'problem', channel_id: 2, impact: { amount: 3011234.5, month: '2027-05', basis: '计算器' }, evidence: 'x', suggested_action: 'y' };
  const ctx = {
    contextText,
    candidatesByRef: new Map([['C1', cand]]),
    scenariosByRef: new Map([['S1', { ref: 'S1', label: '放量', delta: 100, value: 200, target_month: '2027-05', basis: 'b' }]]),
    ids: { ch: new Set([1, 2]), pr: new Set([1]), pay: new Set() },
  };
  const { items, dropped } = validateItems([
    { type: 'problem', priority: 'P0', title: '深圳指尖断供 89 天', evidence: '常态 913.5 单/日', candidate_ref: 'C1', impact_amount: 99999999 },
    { type: 'problem', priority: 'P0', title: '编了个数', evidence: '损失 1234567 元' },          // 输入里没有 → 丢
    { type: 'risk', priority: 'P0', title: '类型不对' },                                         // 枚举不对 → 丢
    { type: 'problem', priority: 'P9', title: '级别不对' },
    { type: 'problem', priority: 'P1', title: '引用不存在', candidate_ref: 'C9' },
    { type: 'opportunity', priority: 'P1', title: '放量', impact_ref: 'S1', channel_id: 77 },    // 渠道 id 不在字典 → 置空
    { type: 'problem', priority: 'P1', title: '重复引用', candidate_ref: 'C1' },
  ], ctx);
  assert.equal(items.length, 2, JSON.stringify(dropped));
  assert.equal(items[0].impact.amount, 3011234.5, '金额必须继承候选，不能用模型写的 99999999');
  assert.equal(items[0].channel_id, 2);
  assert.equal(items[1].impact.amount, 100);
  assert.equal(items[1].channel_id, null);
  assert.equal(dropped.length, 5);
  assert.ok(dropped.some((d) => /数字对不上/.test(d.reason)));
});

test('单位经济口径：LTV 不能被写成出价/获客成本上限（锁定候选文案、补充条目整条丢、简报句置空）', () => {
  const contextText = JSON.stringify({ ltv: 134.08 });
  const cand = { ref: 'C1', key: 'unit_economics', type: 'opportunity', locked_text: true, title: '单位经济：每个新签的生命周期价值', evidence: '规则口径 LTV × 渠道分成比例', suggested_action: '按「LTV × 渠道分成比例」核对' };
  const ctx = { contextText, candidatesByRef: new Map([['C1', cand]]), scenariosByRef: new Map(), ids: { ch: new Set(), pr: new Set(), pay: new Set() } };
  const { items, dropped } = validateItems([
    { type: 'opportunity', priority: 'P2', title: '依据 LTV 指导出价', suggested_action: '将 134.08 元净 LTV 作为各渠道最大出价保护线', candidate_ref: 'C1' },
    { type: 'opportunity', priority: 'P2', title: '出价上限', suggested_action: '以生命周期价值 134.08 元作为获客成本上限' },
  ], ctx);
  assert.equal(items.length, 1, JSON.stringify(dropped));
  assert.equal(items[0].suggested_action, cand.suggested_action, '引用锁定候选时沿用规则文案');
  assert.equal(items[0].title, cand.title);
  assert.ok(dropped.some((d) => /LTV/.test(d.reason)));
  const g = groundBrief({ headline: '新签回暖', today_focus: '把 LTV 134.08 元作为出价保护线' }, contextText);
  assert.equal(g.brief.headline, '新签回暖');
  assert.equal(g.brief.today_focus, null);
});

test('补充条目（无候选引用）最多 4 条', () => {
  const ctx = { contextText: '{}', candidatesByRef: new Map(), scenariosByRef: new Map(), ids: { ch: new Set(), pr: new Set(), pay: new Set() } };
  const raw = Array.from({ length: 7 }, (_, i) => ({ type: 'question', priority: 'P2', title: `问题${'甲乙丙丁戊己庚'[i]}` }));
  const { items, dropped } = validateItems(raw, ctx);
  assert.equal(items.length, 4);
  assert.equal(dropped.length, 3);
});

test('简报落地：对不上的句子删掉；整段都对不上置空（由规则版补位），不留「未核实」进早报', () => {
  const g = groundBrief({ headline: '新签回暖。损失 7777777 元。', summary: '全是 4444444 编的。' }, JSON.stringify({ x: 1 }));
  assert.equal(g.brief.headline, '新签回暖。');
  assert.equal(g.brief.summary, null);
});

test('指纹：候选按规则维度稳定；标题里的天数变化不影响 LLM 补充条目的指纹', () => {
  const a = fingerprintOf({ type: 'problem', key: 'persist:new_sign:ch:2', title: '持续 12 天' });
  const b = fingerprintOf({ type: 'problem', key: 'persist:new_sign:ch:2', title: '持续 13 天' });
  assert.equal(a.fingerprint, b.fingerprint);
  const c = fingerprintOf({ type: 'question', title: '词典低价档 12 天无新签', channel_id: null });
  const d = fingerprintOf({ type: 'question', title: '词典低价档 13 天无新签', channel_id: null });
  assert.equal(c.fingerprint, d.fingerprint);
});

test('合并：模型漏掉的规则候选照样保留（P0 不能因为模型没写就消失）', () => {
  const cands = [
    { ref: 'C1', key: 'k1', type: 'problem', priority: 'P0', title: 'P0 候选', impact: { amount: 5 } },
    { ref: 'C2', key: 'k2', type: 'problem', priority: 'P1', title: 'P1 候选' },
  ];
  const merged = mergeItems([{ type: 'problem', priority: 'P1', title: 'AI 改写的 C2', key: 'k2', source: 'ai', refs: { candidate: 'C2' } }], cands);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].title, 'P0 候选');
  assert.equal(merged[0].source, 'rule');
  assert.equal(merged[1].source, 'ai');
});

/* ----------------------------- 端到端（真库） ----------------------------- */

async function businessSnapshot() {
  const [n, s, intel] = await Promise.all([CpsDailyMetric.count(), CpsDailyMetric.sum('actual_amount'), CpsIntelFeed.count()]);
  return { n, s: Math.round(Number(s)), intel };
}

/** 假分析员：只引用候选，并在第一条里原样复用候选证据（数字都在输入里）；再塞一条编数字的 */
function fakeAnalyst(ctx) {
  const persist = ctx.candidates.find((c) => /深圳指尖新签持续低于常态/.test(c.title));
  const items = [];
  if (persist) items.push({ type: 'problem', priority: 'P0', title: '深圳指尖断供，续费池在缩', evidence: persist.evidence, suggested_action: '联系深圳指尖确认恢复时间表', candidate_ref: persist.ref, impact_amount: 1 });
  items.push({ type: 'opportunity', priority: 'P1', title: '编造机会', evidence: '可多赚 31415926 元', suggested_action: '无' });
  return Promise.resolve({ out: { brief: { headline: '深圳指尖断供仍是头号问题', summary: `模型基线见 S0。`, today_focus: '恢复深圳指尖', blind_spots: '支付通道、消耗、客诉仍为 0%' }, items } });
}

test('AI 模式：落库三张新表之一，金额来自计算器，编数字的条目被丢；业务表与情报表不被写', async () => {
  const before = await businessSnapshot();
  const r = await insightService.runDailyInsights(DATE, { analyst: fakeAnalyst });
  assert.equal(r.mode, 'ai', r.ai_error);
  assert.ok(r.dropped.some((d) => d.title === '编造机会'), '编数字的条目必须丢弃');
  const p0 = await CpsInsight.findOne({ where: { title: '深圳指尖断供，续费池在缩' } });
  assert.ok(p0, '引用候选的 AI 条目必须入库');
  assert.equal(p0.source, 'ai');
  assert.equal(p0.channel_id, chB.id);
  assert.ok(Number(p0.impact_amount) > 0, '恢复常态的回补金额来自计算器，应为正');
  assert.match(p0.impact_basis, /递推比/, 'impact_basis 必须写明出处');
  assert.notEqual(Number(p0.impact_amount), 1, '模型写的 impact_amount 一律忽略');
  const brief = await CpsDailyBrief.findOne({ where: { brief_date: DATE } });
  assert.equal(brief.mode, 'ai');
  assert.ok(JSON.parse(brief.kpi_json).new_sign > 0);
  const coverage = JSON.parse(brief.inputs_json).coverage;
  assert.ok(coverage.find((c) => c.key === 'pay_channel').coverage_pct === 0, '0% 必须显示 0%');
  assert.deepEqual(await businessSnapshot(), before, '业务表只读，情报表只在人工确认后写');
  assert.match(r.popo_appendix, /今日简报/);
  assert.match(r.popo_appendix, /P0/);
});

test('同一问题第二天不重复起一条，而是「已持续 N 天」', async () => {
  const countBefore = await CpsInsight.count();
  const next = '2026-10-16';
  await CpsDailyMetric.bulkCreate([row(next, chA.id, pr.id, 1500, 5000), row(next, chB.id, pr.id, 0, 3000)]);
  await insightService.runDailyInsights(next, { analyst: fakeAnalyst });
  const p0 = await CpsInsight.findOne({ where: { title: '深圳指尖断供，续费池在缩' } });
  assert.equal(p0.seen_days, 2);
  assert.equal(p0.last_seen_date, next);
  assert.equal(p0.insight_date, DATE);
  // 同日重跑幂等：seen_days 不再加
  await insightService.runDailyInsights(next, { analyst: fakeAnalyst });
  await p0.reload();
  assert.equal(p0.seen_days, 2);
  assert.ok(await CpsInsight.count() <= countBefore + 2, '不应整批重复创建');
});

test('LLM 失败：降级为规则版简报，标明「AI 未生成」，P0 候选仍入库', async () => {
  const r = await insightService.runDailyInsights('2026-10-16', { analyst: async () => { throw new Error('gateway down'); } });
  assert.equal(r.mode, 'rule');
  assert.equal(r.ai_error, 'gateway down');
  const brief = await CpsDailyBrief.findOne({ where: { brief_date: '2026-10-16' } });
  assert.equal(brief.mode, 'rule');
  assert.match(brief.body, /AI 未生成/);
  // 2026-11-06：哨兵逐条明细不再整段塞进作战室简报（文字墙），只给条数和去处；早报里哨兵正文照旧完整
  assert.doesNotMatch(brief.body, /连包投流哨兵 ·/, '规则版简报不再内嵌哨兵全文');
  assert.match(brief.body, /异动哨兵/, '规则版要指向异动哨兵页签');
  assert.match(r.popo_appendix, /AI 未生成，规则版/);
  assert.ok(r.items.some((i) => i.priority === 'P0' && i.source === 'rule'));
});

test('事项到期：写一条「到期待复盘」，每个事项只提醒一次', async () => {
  const a = await CpsAction.create({ title: '深圳指尖恢复新签时间表', status: 'open', review_date: '2026-10-10', owner_name: '商务' });
  await insightService.runDailyInsights('2026-10-16', { analyst: async () => { throw new Error('x'); } });
  await a.reload();
  assert.ok(a.review_reminded_at, '提醒后要打戳');
  const q = await CpsInsight.findAll({ where: { insight_type: 'question', source: 'action_review' } });
  assert.equal(q.length, 1);
  assert.match(q[0].title, /到期待复盘/);
  await insightService.runDailyInsights('2026-10-16', { analyst: async () => { throw new Error('x'); } });
  assert.equal(await CpsInsight.count({ where: { source: 'action_review' } }), 1);
});

/* ----------------------------- cron 段落独立 ----------------------------- */

test('cron：分析员段抛错不影响预警 / 哨兵推送 / 队列断档，且自己外发失败', async () => {
  const cpsCronService = require('../src/services/cpsCronService');
  const cpsAlertService = require('../src/services/cpsAlertService');
  const cohort = require('../src/services/cpsCohortForecastService');
  const origRun = insightService.runDailyInsights;
  const origCheck = cpsAlertService.checkAlertsForDate;
  const origGap = cohort.checkCohortGap;
  const gapCalls = [];
  insightService.runDailyInsights = async () => { throw new Error('insights boom'); };
  cpsAlertService.checkAlertsForDate = async () => [{ id: 1 }];
  cohort.checkCohortGap = async (d) => { gapCalls.push(d); return null; };
  sent.length = 0;
  try {
    const r = await cpsCronService.runDailyCpsJob(DATE);
    assert.equal(r.alerts, 1);
    assert.deepEqual(r.errors, [], 'errors 只记预警段（既有约定）');
    assert.deepEqual(r.insights, { failed: true });
    assert.ok(r.sentinel, '哨兵照常跑完');
    assert.deepEqual(gapCalls, [DATE], '队列断档照跑');
    const sentinelPush = sent.find((p) => p.collapseId === `cps_sentinel_${DATE}`);
    assert.ok(sentinelPush, '哨兵推送照发');
    assert.doesNotMatch(sentinelPush.body, /今日简报/, '分析员失败时不拼简报');
    assert.ok(sent.some((p) => /每日分析员失败/.test(p.title) && /insights boom/.test(p.body)), '失败必须外发');
  } finally {
    insightService.runDailyInsights = origRun;
    cpsAlertService.checkAlertsForDate = origCheck;
    cohort.checkCohortGap = origGap;
  }
});

test('cron：简报 + P0 事项并进哨兵推送，合并成一条，沿用哨兵 collapseId；哨兵只算一次', async () => {
  const cpsCronService = require('../src/services/cpsCronService');
  const cpsAlertService = require('../src/services/cpsAlertService');
  const sentinelService = require('../src/services/cpsSentinelService');
  const cohort = require('../src/services/cpsCohortForecastService');
  const origRun = insightService.runDailyInsights;
  const origCheck = cpsAlertService.checkAlertsForDate;
  const origGap = cohort.checkCohortGap;
  const origSentinel = sentinelService.runSentinel;
  let sentinelCalls = 0;
  sentinelService.runSentinel = async (...args) => { sentinelCalls += 1; return origSentinel(...args); };
  insightService.runDailyInsights = async (date, opts) => {
    await opts.sentinelPromise;
    return { mode: 'ai', items: [], created: 0, dropped: [], ai_error: null, popo_appendix: '\n—— 今日简报 ——\nAPPENDIX-MARK' };
  };
  cpsAlertService.checkAlertsForDate = async () => [];
  cohort.checkCohortGap = async () => null;
  sent.length = 0;
  try {
    await cpsCronService.runDailyCpsJob(DATE);
    const pushes = sent.filter((p) => p.collapseId === `cps_sentinel_${DATE}`);
    assert.equal(pushes.length, 1, '只发一条');
    assert.match(pushes[0].body, /APPENDIX-MARK/);
    assert.match(pushes[0].popo.content, /APPENDIX-MARK/);
    assert.equal(sentinelCalls, 1, '分析员与哨兵推送共用同一次哨兵计算');
  } finally {
    insightService.runDailyInsights = origRun;
    cpsAlertService.checkAlertsForDate = origCheck;
    cohort.checkCohortGap = origGap;
    sentinelService.runSentinel = origSentinel;
  }
});

test('cron：哨兵挂了但简报生成了 → 简报单独发一条', async () => {
  const cpsCronService = require('../src/services/cpsCronService');
  const cpsAlertService = require('../src/services/cpsAlertService');
  const sentinelService = require('../src/services/cpsSentinelService');
  const cohort = require('../src/services/cpsCohortForecastService');
  const origRun = insightService.runDailyInsights;
  const origCheck = cpsAlertService.checkAlertsForDate;
  const origGap = cohort.checkCohortGap;
  const origSentinel = sentinelService.runSentinel;
  sentinelService.runSentinel = async () => { throw new Error('sentinel boom'); };
  insightService.runDailyInsights = async () => ({ mode: 'rule', items: [], created: 0, dropped: [], ai_error: 'x', popo_appendix: '\nBRIEF-ONLY' });
  cpsAlertService.checkAlertsForDate = async () => [];
  cohort.checkCohortGap = async () => null;
  sent.length = 0;
  try {
    await cpsCronService.runDailyCpsJob(DATE);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(sent.some((p) => /哨兵执行失败/.test(p.title)), '哨兵失败照旧外发');
    assert.ok(sent.some((p) => p.collapseId === `cps_brief_${DATE}` && /BRIEF-ONLY/.test(p.body)), '简报单独发');
  } finally {
    insightService.runDailyInsights = origRun;
    cpsAlertService.checkAlertsForDate = origCheck;
    cohort.checkCohortGap = origGap;
    sentinelService.runSentinel = origSentinel;
  }
});
