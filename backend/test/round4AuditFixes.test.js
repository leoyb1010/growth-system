/**
 * 第 4 轮审计修复的回归（外部审计方 Astra 提出的 12 条 + 主控自查 4 处）
 * ------------------------------------------------------------------
 * 锁死的不变量：
 *  1. 日报 / 每日提醒的 CPS 内容按「CPS 专用范围」给：主角色是渠道账号、或内部角色叠加
 *     cps_role=channel_user 的，一律只看绑定渠道；内部运营看全部渠道。
 *  2. 经营 KPI 块要 kpi.read，并按 KPI 数据范围收窄（不跨部门）。
 *  3. 部门负责人配置不凭空造权限：外部角色 / 缺权限账号不因负责人配置看到部门数据。
 *  4. 没有 action_item.read 的账号：读不到行动项，也不能被指派行动项。
 *  5. 外部引导句之后的连续列表项（含换行）沿用外部来源。
 *  6. Agent：显式指定范围外项目 → 403；商机按完整可见项目集合过滤。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.GROWTH_PUSH_TARGET_USERNAME = 'r4_target';
delete process.env.SEARCH_API_PROVIDER; delete process.env.SEARCH_API_KEY;

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment');
const { sequelize, Department, User, Project, Kpi, ActionItem, CpsChannel, CpsProduct, CpsDailyMetric, CpsAlertEvent, ProjectOpportunity } = require('../src/models');
const workReminder = require('../src/services/workReminderService');
const actionItemController = require('../src/controllers/actionItemController');
const opportunityController = require('../src/controllers/projectOpportunityController');
const userController = require('../src/controllers/userController');
const agentController = require('../src/controllers/agentController');
const identityService = require('../src/services/agentIdentityService');
const aiOpp = require('../src/ai/services/aiOpportunityService');

const { buildDailyReport, buildRemindersForUser, _internal } = workReminder;
const { quarter: QUARTER, year: YEAR } = require('../src/utils/projectPeriod').periodAt(new Date());
const YD = moment().subtract(1, 'day').format('YYYY-MM-DD');
const TODAY = moment().format('YYYY-MM-DD');
const PW = 'x'.repeat(20);

let d1, d2, c1, c2, prod, admin;
const users = {};
const mkUser = (key, attrs) => User.create({ password_hash: PW, status: 'active', ...attrs }).then((u) => { users[key] = u; return u; });

test.before(async () => {
  await sequelize.sync({ force: true });
  d1 = await Department.create({ name: '四轮部门一' });
  d2 = await Department.create({ name: '四轮部门二' });
  c1 = await CpsChannel.create({ code: 'r4-c1', name: '渠道甲' });
  c2 = await CpsChannel.create({ code: 'r4-c2', name: '渠道乙' });
  prod = await CpsProduct.create({ code: 'r4-p', name: '产品A' });
  admin = await mkUser('admin', { username: 'r4_admin', name: '管理员', role: 'admin' });
  await mkUser('cpsOpsOverlay', { username: 'r4_ops_overlay', name: '运营叠加渠道', role: 'cps_ops', cps_role: 'channel_user', cps_channel_id: c1.id });
  await mkUser('staffOverlay', { username: 'r4_staff_overlay', name: '成员叠加渠道', role: 'dept_staff', dept_id: d1.id, cps_role: 'channel_user', cps_channel_id: c1.id });
  await mkUser('cpsOps', { username: 'r4_ops', name: 'CPS运营', role: 'cps_ops' });
  await mkUser('staffOps', { username: 'r4_staff_ops', name: '成员叠加运营', role: 'dept_staff', dept_id: d1.id, cps_role: 'admin' });
  await mkUser('channel', { username: 'r4_channel', name: '渠道商', role: 'cps_channel_user', dept_id: d1.id, cps_channel_id: c1.id });
  await mkUser('viewer', { username: 'r4_viewer', name: '观察者', role: 'cps_channel_viewer', cps_channel_id: c1.id });
  await mkUser('aso', { username: 'r4_aso', name: 'ASO专项', role: 'aso_viewer', dept_id: d1.id });
  await mkUser('mgr', { username: 'r4_mgr', name: '部门经理', role: 'dept_manager', dept_id: d1.id });
  await mkUser('staff', { username: 'r4_staff', name: '成员', role: 'dept_staff', dept_id: d1.id });

  // 经营 KPI：两个部门各有同名独立指标与 GMV（金额不同，便于断言有没有跨部门）
  await Kpi.bulkCreate([
    { dept_id: d1.id, quarter: QUARTER, year: YEAR, indicator_name: 'CPS GMV', target: 1000, actual: 111, unit: '万元' },
    { dept_id: d2.id, quarter: QUARTER, year: YEAR, indicator_name: 'CPS GMV', target: 2000, actual: 222, unit: '万元' },
    { dept_id: d1.id, quarter: QUARTER, year: YEAR, indicator_name: '学习会员GMV', target: 500, actual: 55, unit: '万元' },
    { dept_id: d2.id, quarter: QUARTER, year: YEAR, indicator_name: '学习会员GMV', target: 600, actual: 66, unit: '万元' },
    { dept_id: d1.id, quarter: QUARTER, year: YEAR, indicator_name: 'GMV', target: 3000, actual: 333, unit: '万元' },
    { dept_id: d2.id, quarter: QUARTER, year: YEAR, indicator_name: 'GMV', target: 4000, actual: 444, unit: '万元' },
  ]);
  // CPS 昨日流水：两个渠道金额不同
  await CpsDailyMetric.bulkCreate([
    { stat_date: YD, channel_id: c1.id, product_id: prod.id, actual_amount: 1000, new_sign_amount: 300, renewal_amount: 700, new_sign_count: 10 },
    { stat_date: YD, channel_id: c2.id, product_id: prod.id, actual_amount: 2000, new_sign_amount: 600, renewal_amount: 1400, new_sign_count: 20 },
  ]);
  await CpsAlertEvent.bulkCreate([
    { rule_code: 'r4', level: 'warning', channel_id: c1.id, product_id: prod.id, metric: 'refund_rate', metric_value: 0.3, threshold_value: 0.2, title: '[退款率监控] 渠道甲', message: 'refund_rate=0.3000, 阈值>=0.2', status: 'open' },
    { rule_code: 'r4', level: 'warning', channel_id: c2.id, product_id: prod.id, metric: 'refund_rate', metric_value: 0.4, threshold_value: 0.2, title: '[退款率监控] 渠道乙', message: 'refund_rate=0.4000, 阈值>=0.2', status: 'open' },
  ]);
  await ActionItem.create({ title: '内部行动项（含项目名）', owner_id: users.channel.id, status: 'pending', due_date: TODAY });
  await ActionItem.create({ title: 'ASO账号行动项', owner_id: users.aso.id, status: 'pending', due_date: TODAY });
  await ActionItem.create({ title: '成员自己的行动项', owner_id: users.staff.id, status: 'pending', due_date: TODAY });
});
test.after(async () => { await sequelize.close(); });

test('推送目标改为专项、普通成员、渠道或叠加渠道时，不能接收公司汇总及内部 CPS 告警', async () => {
  const owners = require('../src/services/businessOwnerService');
  const { resolveAlertRecipients } = require('../src/services/cpsAlertService').__private;
  const target = await mkUser('target', { username: 'r4_target', name: '目标', role: 'admin', dept_id: d1.id });
  assert.deepEqual(await owners.companyOwnerIds(), [target.id]);
  const evt = { channel_id: c1.id, product_id: prod.id };
  assert.ok((await resolveAlertRecipients(evt)).internalIds.includes(target.id));
  for (const [role, cps_role] of [['aso_viewer', null], ['dept_staff', null], ['cps_channel_user', null], ['admin', 'channel_user']]) {
    await target.update({ role, cps_role, cps_channel_id: c1.id });
    assert.deepEqual(await owners.companyOwnerIds(), [], role);
    const groups = await resolveAlertRecipients(evt);
    assert.ok(!groups.internalIds.includes(target.id), role);
    assert.equal(groups.channelIds.includes(target.id), !!cps_role || role === 'cps_channel_user');
  }
});

test('负责人旧配置不能把叠加渠道的成员提升为部门经理', () => {
  const u = users.staffOverlay.toJSON();
  assert.equal(_internal.ownerView(u, { managedDept: new Map([[u.id, d2.id]]) }).role, 'dept_staff');
});

test('外部列表里整句被删，不能给下一句添加列表标记或继承外部数字', () => {
  const { groundText } = require('../src/ai/utils/numberGrounding');
  const { createSentenceGate } = require('../src/ai/services/aiAgentLoopService')._internal;
  for (const end of ['。', '！', '？']) {
    const input = '外部检索显示：\n1. 市场规模 777 亿' + end + '普通句子 500 万元。\n2. 同比增长 37%。';
    const direct = groundText(input, [], [500, 37]);
    assert.equal(direct.removed, 2);
    assert.doesNotMatch(direct.text, /777|500|普通句子/);
    assert.match(direct.text, /2\. 同比增长 37%/);
    let streamed = '';
    const gate = createSentenceGate([], part => { streamed += part; }, [500, 37]);
    for (const c of input) gate.push(c);
    gate.finish();
    assert.equal(streamed, direct.text);
  }
});

test('已核验身份遇到会话写入故障时仍返回本轮回答，不留半轮消息或空会话', async t => {
  const { AiMessage, AiConversation } = require('../src/models');
  const ai = require('../src/ai/controllers/aiController');
  const bot = require('../src/ai/services/aiPopoChatService');
  const u = await mkUser('writeFail', { username: 'r4_writefail', role: 'dept_manager', name: '写入降级', dept_id: d1.id });
  const req = () => ({ body: { query: '项目进展如何' }, user: u, access: require('../src/middleware/auth').buildAccess(u) });
  t.mock.method(require('../src/ai/services/aiLLMProvider'), 'isAvailable', () => true);
  t.mock.method(require('../src/ai/services/aiAgentLoopService'), 'runAgent', async ({ send }) => {
    send({ type: 'content', text: '已核实的回答' });
    return { text: '已核实的回答', sources: [] };
  });
  const create = AiMessage.create.bind(AiMessage);
  const write = t.mock.method(AiMessage, 'create', async (data, opts) => {
    if (data.role === 'assistant') throw new Error('模拟临时写入失败');
    return create(data, opts);
  });
  const chunks = [];
  await ai.streamChat(req(), { setHeader() {}, on() {}, write: s => chunks.push(s), end() {} });
  assert.match(chunks.join(''), /已核实的回答/);
  assert.match(chunks.join(''), /"type":"done"/);
  assert.doesNotMatch(chunks.join(''), /"type":"error"/);
  assert.match(chunks.join(''), /"conversationId":null/);
  assert.match(await bot.ask(req(), '项目进展如何'), /已核实的回答/);
  assert.equal(write.mock.callCount(), 4);
  assert.equal(await AiMessage.count({ where: { user_id: u.id } }), 0);
  assert.equal(await AiConversation.count({ where: { user_id: u.id } }), 0);
});

test('全范围账号叠加单渠道时，公司预测提醒不进入目标日报', async t => {
  const { ForecastAlertEvent } = require('../src/models');
  const find = t.mock.method(ForecastAlertEvent, 'findAll', async () => []);
  for (const role of ['admin', 'supervisor']) {
    const u = { ...users.target.toJSON(), role, cps_role: 'channel_user', cps_channel_id: c1.id };
    assert.equal(await _internal.forecastAlertsBlock(u, {}), null);
  }
  assert.equal(find.mock.callCount(), 0);
});

test('Web 工具问答、旧流式链路和 POPO 都拒绝把生成中的回复保存到变更后的会话', async t => {
  const ai = require('../src/ai/controllers/aiController');
  const llm = require('../src/ai/services/aiLLMProvider');
  const { AiConversation } = require('../src/models');
  const { buildAccess } = require('../src/middleware/auth');
  const user = await mkUser('during', { username: 'r4_during', role: 'dept_manager', name: '生成中', dept_id: d1.id });
  const req = () => ({ body: { query: '项目当前进展如何' }, user, access: buildAccess(user) });
  let legacy = false;
  const change = () => user.update({ dept_id: user.dept_id === d1.id ? d2.id : d1.id });
  t.mock.method(llm, 'isAvailable', () => true);
  t.mock.method(require('../src/ai/services/aiAgentLoopService'), 'runAgent', async () => {
    if (legacy) throw Object.assign(new Error('unsupported'), { toolsUnsupported: true });
    await change();
    return { text: '原项目数据', sources: [] };
  });
  t.mock.method(require('../src/ai/services/aiContextService'), 'assembleContext', async opts => ({ ...opts, pageData: {}, derivedSignals: {} }));
  t.mock.method(llm, 'callStreamWithLog', async (_s, _p, _o, write) => { await change(); write('原项目数据。'); });
  for (legacy of [false, true]) {
    const chunks = [];
    await ai.streamChat(req(), { setHeader() {}, on() {}, write: s => chunks.push(s), end() {} });
    assert.match(chunks.join(''), /权限已变化/);
    assert.doesNotMatch(chunks.join(''), /"type":"done"/);
  }
  legacy = false;
  const reply = await require('../src/ai/services/aiPopoChatService').ask(req(), '项目当前进展如何');
  assert.match(reply, /权限已变化/);
  assert.doesNotMatch(reply, /原项目数据/);
  assert.equal(await AiConversation.count({ where: { user_id: user.id } }), 0);
});

test('普通单轮问答不会把输入中的数字当成页面事实', async t => {
  const llm = require('../src/ai/services/aiLLMProvider');
  t.mock.method(llm, 'isAvailable', () => true);
  t.mock.method(llm, 'callWithLog', async () => '本部门全年预测 9876 万元。');
  const { handleChat } = require('../src/ai/services/aiOrchestrator');
  const result = await handleChat({ query: '预测是 9876 万元吗', currentUser: { id: users.mgr.id, role: 'department_manager' },
    context: { currentPage: 'dashboard', currentObject: { projectId: 9876 }, pageData: {}, derivedSignals: {} } });
  assert.equal(result.isMock, false);
  assert.doesNotMatch(result.answer, /9876/);
  assert.match(result.answer, /核实/);
});

test('推送与合并摘要按权限分开，旧范围的待阅正文不进入日报', async () => {
  const { Notification } = require('../src/models');
  const push = require('../src/services/pushTargetService');
  const notify = require('../src/services/notificationService');
  const target = users.target;
  const payload = { type: 'digest', channels: ['inapp'], title: '上次权限摘要', body: '不可复用的旧内容', data: { summary_extra: true } };
  assert.equal((await push.notifyTarget(payload)).skipped, true);
  await target.update({ role: 'dept_staff', cps_role: null });
  await notify.notify([target.id], { ...payload, digestKey: 'r4:test' });
  await target.update({ role: 'admin' });
  const report = await buildDailyReport(target.toJSON(), await fullCtx());
  assert.doesNotMatch(JSON.stringify(report), /不可复用的旧内容/);
  await notify.notify([target.id], { ...payload, title: '新权限摘要', digestKey: 'r4:test' });
  assert.equal(await Notification.count({ where: { user_id: target.id, digest_key: 'r4:test' } }), 2);
  const current = await buildDailyReport(target.toJSON(), await fullCtx());
  assert.match(JSON.stringify(current), /新权限摘要/);
  assert.doesNotMatch(JSON.stringify(current), /上次权限摘要/);
});

test('部门周报叠加单渠道不带全渠道 CPS 明细，内部运营可读，混合渠道管理员不能取公司附件', async t => {
  const auth = require('../src/middleware/auth');
  const reports = require('../src/controllers/weeklyReportController');
  const { WeeklyReport } = require('../src/models');
  const content = { project_progress: [{ name: '项目', dept_id: d1.id, dept_name: d1.name }],
    cps_summary: { memo: '公司流水' }, business_summary: { cps: { memo: '公司流水' } } };
  t.mock.method(WeeklyReport, 'findOne', async () => ({ id: 77, content_json: content }));
  for (const u of [users.staffOverlay, users.staffOps]) {
    const res = mockRes();
    await reports.getReportById({ user: u, access: auth.buildAccess(u), params: { id: 77 }, deptFilter: d1.id }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.stringify(res.body).includes('公司流水'), u === users.staffOps);
  }
  const access = auth.buildAccess({ ...admin.toJSON(), cps_role: 'channel_user', cps_channel_id: c1.id });
  const res = mockRes();
  auth.applyDataScope('weekly_report')({ access }, res, () => assert.fail('不得放行公司附件'));
  assert.equal(res.statusCode, 403);
});

test('撤销叠加权限、调岗、损坏白名单、停用后，历史会话和生成中答案均失效', async () => {
  const svc = require('../src/ai/services/aiConversationService');
  const u = await mkUser('changes', { username: 'r4_changes', name: '轮岗', role: 'dept_staff', dept_id: d1.id, aso_role: 'admin' });
  for (const change of [
    { aso_role: null }, { role: 'aso_viewer', cps_role: 'ops' }, { cps_role: null },
    { role: 'dept_staff', cps_role: 'channel_user', cps_channel_id: c1.id },
    { cps_product_ids: 'broken' }, { status: 'disabled' },
  ]) {
    const fp = await svc._internal.currentFingerprint(u.id);
    const c = await svc.ensureConversation(u.id, null, '原权限');
    await u.update(change);
    assert.equal(await svc.getConversationMessages(c.id, u.id), null, JSON.stringify(change));
    assert.equal(await svc.ensureConversation(u.id, c.id, '生成中途变更', fp), null);
    assert.equal(await svc.ensureConversation(u.id, null, '新对话也不重绑', fp), null);
  }
  await u.update({ status: 'active', cps_product_ids: '[1,2]' });
  const good = await svc.ensureConversation(u.id, null, '应可见');
  await u.update({ cps_product_ids: '[3]' });
  await svc.ensureConversation(u.id, null, '不可见');
  await u.update({ cps_product_ids: '[2,1]' });
  assert.deepEqual((await svc.listConversations(u.id, { limit: 1 })).map(c => c.id), [good.id]);
});

test('部门名只匹配全名，含标点的短英文名不产生无效正则', async () => {
  const terms = require('../src/services/search/sensitiveTerms');
  await Department.create({ name: '用户增长部' });
  terms.resetCache();
  assert.equal(await terms.findInternalLeak('用户增长'), false);
  assert.equal(await terms.findInternalLeak('用户增长部'), true);
  assert.equal(terms._internal.contains('无关', 'abcd', { raw: 'AB (C D' }), false);
});

const reportCtx = () => ({
  quarter: QUARTER, year: YEAR, tp: 50, yd: YD, now: new Date(),
  depts: [d1, d2], deptName: new Map([[d1.id, d1.name], [d2.id, d2.name]]), managedDept: new Map(),
  kpis: [], openAlerts: [], cpsYesterday: [], cps7: [], cpsChannelName: new Map(), cpsProductName: new Map(),
  getForecast: async () => null, sentinel: null, sentinelKnown: null, sentinelMissed: [], degraded: [],
});
const fullCtx = async () => {
  const ctx = reportCtx();
  ctx.kpis = await Kpi.findAll({ where: { quarter: QUARTER, year: YEAR }, raw: true });
  ctx.openAlerts = await CpsAlertEvent.findAll({ raw: true });
  ctx.cpsYesterday = await CpsDailyMetric.findAll({ where: { stat_date: YD }, raw: true });
  ctx.cps7 = await CpsDailyMetric.findAll({ where: { stat_date: YD }, raw: true });
  ctx.cpsChannelName = new Map([[c1.id, c1.name], [c2.id, c2.name]]);
  ctx.cpsProductName = new Map([[prod.id, prod.name]]);
  return ctx;
};
const mockRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

test('账号降权后通知列表、未读数、按 ID 操作和 Agent 历史都不回显原权限内容', async t => {
  const { Notification } = require('../src/models');
  const inbox = require('../src/controllers/notificationController');
  const u = await mkUser('past', { username: 'r4_history', name: '历史', role: 'dept_manager', dept_id: d1.id });
  const n = await Notification.create({ user_id: u.id, type: 'forecast_alert', title: '原部门预测' });
  const made = await inbound(t, u, { text: '创建待办：内部安排', message_id: 'history-1', execute_confirmed: true });
  assert.equal(made.body.data?.status, 'executed', JSON.stringify(made.body));
  const get = async (fn, args = {}) => {
    const res = mockRes();
    await fn({ user: u.toJSON(), query: {}, ...args }, res);
    return res;
  };
  const requests = async () => (await get(agentController.listRequests)).body.data.data;
  const drafts = async () => (await get(agentController.listDrafts)).body.data.data;
  assert.equal((await requests()).length, 1);
  const [draft] = await drafts();
  assert.ok(draft.Effects.length);
  assert.equal(draft.Effects[0].new_values, undefined);
  assert.equal((await get(inbox.getNotifications)).body.data.items[0].title, '原部门预测');
  await u.update({ role: 'aso_viewer' });
  assert.deepEqual(await requests(), []);
  assert.deepEqual(await drafts(), []);
  assert.deepEqual((await get(inbox.getNotifications)).body.data.items, []);
  assert.equal((await get(inbox.getUnreadCount)).body.data.count, 0);
  assert.equal((await get(inbox.archive, { params: { id: n.id } })).statusCode, 404);
  assert.equal((await n.reload()).archived_at, null);
});

test('负责人解绑写入失败时账号改动一起回滚，停用、删除和无效 ASO 值都拒绝', async t => {
  const u = await mkUser('managerTx', { username: 'r4_tx', name: '事务', role: 'dept_manager', dept_id: d1.id });
  const binding = await Department.create({ name: '事务测试', manager_user_id: u.id });
  const call = async (fn, body) => {
    const res = mockRes();
    await fn({ params: { id: u.id }, user: admin, body }, res);
    return res.statusCode;
  };
  assert.equal(await call(userController.disableUser, {}), 400);
  assert.equal(await call(userController.deleteUser, {}), 400);
  assert.equal(await call(userController.updateUser, { aso_role: 'bad-role' }), 400);
  t.mock.method(Department, 'update', async () => { throw new Error('模拟解绑失败'); });
  assert.equal(await call(userController.updateUser, { role: 'aso_viewer' }), 500);
  assert.equal((await u.reload()).role, 'dept_manager');
  assert.equal((await binding.reload()).manager_user_id, u.id);
});

test('洞察标题、原因与行动描述不向部门账号发送其他部门预测，管理员保留完整正文', async t => {
  const { WeeklyInsight } = require('../src/models');
  const svc = require('../src/services/weeklyInsightService');
  const notices = new Map();
  t.mock.method(require('../src/services/notificationService'), 'notify', async ([uid], evt) => notices.set(uid, evt));
  const assignedAdmin = await mkUser('orgAdmin', { role: 'admin', username: 'r4_org_admin', name: '部门内管理员', dept_id: d1.id });
  const result = { headline: '另一部门预测 8234 万元', actions: [users.mgr, users.staffOps, assignedAdmin].map(u =>
    ({ title: '追踪另一部门 4321 万元', owner_user_id: u.id, why: '差额 455 万元' })) };
  const row = await WeeklyInsight.create({ week_start: '2026-11-02', week_end: '2026-11-08', result_json: JSON.stringify(result) });
  const { created } = await svc.confirmAndDistribute(row, { adminUser: assignedAdmin });
  assert.equal(created.length, 3);
  for (const a of created) {
    const message = notices.get(a.owner_id);
    assert.ok(message);
    const text = [a.title, a.description, message.title, message.body].join(' ');
    if (a.owner_id === assignedAdmin.id) assert.match(message.title, /8234/);
    else assert.doesNotMatch(text, /另一部门|8234|4321|455/);
  }
  const req = { user: users.mgr, access: require('../src/middleware/auth').buildAccess(users.mgr),
    dataScope: { type: 'department', deptId: d1.id }, query: { source_type: 'weekly_insight' } };
  const res = mockRes();
  await actionItemController.list(req, res);
  assert.equal(res.body.data.data.length, 3);
  for (const item of res.body.data.data) assert.doesNotMatch(item.title + item.description, /另一部门|8234|4321|455/);
  assert.doesNotMatch(JSON.stringify(res.body.data), /另一部门|8234 万元|4321 万元|455 万元/);
  const ai = await require('../src/ai/tools/toolRunner').runTool('query_actions_risks', { type: 'action', limit: 15 }, req);
  assert.ok(ai.data.items.some(i => i.owner_id === assignedAdmin.id));
  assert.doesNotMatch(ai.data.items.map(i => i.title).join(' '), /另一部门|8234|4321|455/);
  assert.doesNotMatch(JSON.stringify(ai), /另一部门|8234 万元|4321 万元|455 万元/);
});

test('交接受托部门后原负责人看不到对应日报和预测，其他通知保留，过期快照不能补发', async () => {
  const u = await mkUser('delegate', { username: 'r4_delegate', role: 'dept_staff', name: '代理负责人', dept_id: d1.id });
  const delegated = await Department.create({ name: '临时受托部门', manager_user_id: u.id });
  const service = require('../src/services/notificationService');
  const inbox = require('../src/controllers/notificationController');
  const list = async () => {
    const res = mockRes();
    await inbox.getNotifications({ user: u, query: {} }, res);
    return res.body.data.items.map(n => n.title).sort();
  };
  const ctx = await fullCtx();
  ctx.managedDept = await require('../src/services/businessOwnerService').managedDeptMap();
  const report = await buildDailyReport(u.toJSON(), ctx);
  const daily = { type: 'work_reminder', channels: ['inapp'], managedDeptId: report.managedDeptId, title: '受托日报', digestKey: 'work_reminder:daily' };
  const forecast = { type: 'forecast_alert', channels: ['inapp'], title: '受托预测', data: { scope_type: 'dept', scope_id: delegated.id } };
  const send = evt => service.notify([u.id], evt);
  await send(daily);
  await send(forecast);
  await send({ type: 'system', channels: ['inapp'], title: '个人设置' });
  assert.deepEqual(await list(), ['个人设置', '受托日报', '受托预测']);
  await delegated.update({ manager_user_id: users.mgr.id });
  assert.deepEqual(await list(), ['个人设置']);
  assert.equal((await send(daily)).inapp, 0);
  assert.equal((await send(forecast)).inapp, 0);
  await send({ ...daily, managedDeptId: null, title: '本人日报' });
  assert.deepEqual(await list(), ['个人设置', '本人日报']);
});

test('SQLite 导入建产品权限在登录模型和原始行上一致，支持新建、续写和撤权', async () => {
  const { accessFingerprint, currentFingerprint } = require('../src/utils/accessFingerprint');
  const conv = require('../src/ai/services/aiConversationService');
  const user = await mkUser('import', { username: 'r4_import', name: '导入', role: 'dept_staff',
    dept_id: d1.id, cps_role: 'channel_user', cps_channel_id: c1.id, cps_import_create_product: true });
  await user.reload();
  const fp = accessFingerprint(user);
  assert.equal(await currentFingerprint(user.id), fp);
  const turn = { userId: user.id, startedWith: fp, query: '签约量', result: { text: '已有记录' } };
  const c = await conv.saveGeneratedTurn(turn);
  assert.ok(c?.id);
  assert.equal((await conv.saveGeneratedTurn({ ...turn, conversationId: c.id })).id, c.id);
  assert.equal((await conv.getConversationMessages(c.id, user.id)).messages.length, 4);
  await user.update({ cps_import_create_product: false });
  assert.notEqual(await currentFingerprint(user.id), fp);
  assert.equal(await conv.getConversationMessages(c.id, user.id), null);
});

test('Agent 快速更新、风险记录和默认负责人在草稿前复核，协作人可以确认进展', async t => {
  const project = await Project.create({ name: '协作测试', type: '渠道', dept_id: d1.id, owner_name: '团队',
    member_user_ids: JSON.stringify([users.staff.id]), quarter: QUARTER, year: YEAR });
  const outside = await Project.create({ name: '其他部门测试', type: '渠道', dept_id: d2.id, owner_name: '团队', quarter: QUARTER, year: YEAR });
  assert.equal((await inbound(t, users.staffOverlay, { text: '创建待办：发资料' })).statusCode, 403);
  assert.equal((await inbound(t, users.mgr, { text: '记录风险：排期延期', selected_project_id: outside.id })).statusCode, 403);
  assert.equal((await inbound(t, users.staff, { text: '更新项目进展', selected_project_id: outside.id })).statusCode, 403);
  const r = await inbound(t, users.staff, { text: '更新项目进展，已交付材料', selected_project_id: project.id });
  assert.equal(r.body.data?.status, 'pending_confirm', JSON.stringify(r.body));
  const res = mockRes();
  await agentController.confirmDraft({ params: { id: r.body.data.draft.id }, body: { confirm_code: r.body.data.confirm_code }, user: users.staff }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.match((await project.reload()).weekly_progress, /已交付材料/);
});

test('商机和体检的采纳、转派按接收人复核来源，拒绝后不写入', async () => {
  const p = await Project.create({ name: '来源一', type: '渠道', dept_id: d1.id, owner_name: users.staff.name,
    owner_user_id: users.staff.id, quarter: QUARTER, year: YEAR });
  const other = await Project.create({ name: '来源二', type: '渠道', dept_id: d2.id, owner_name: '其他', quarter: QUARTER, year: YEAR });
  const intel = await ProjectOpportunity.create({ project_id: p.id, dept_id: d1.id, opportunity_type: 'policy',
    source_type: 'intel', title: '仅内部情报', dedupe_hash: 'r4-intel-source' });
  const req = { user: admin, access: require('../src/middleware/auth').buildAccess(admin), dataScope: { type: 'all' } };
  const adopt = mockRes();
  await opportunityController.update({ ...req, params: { id: intel.id }, body: { status: 'adopted', owner_id: users.staff.id } }, adopt);
  assert.equal(adopt.statusCode, 403);
  assert.equal((await intel.reload()).status, 'new');
  const item = await ActionItem.create({ title: '情报', source_type: 'opportunity', source_id: intel.id, owner_id: admin.id });
  const transfer = mockRes();
  await actionItemController.update({ ...req, params: { id: item.id }, body: { owner_id: users.staff.id } }, transfer);
  assert.equal(transfer.statusCode, 403);
  assert.equal((await item.reload()).owner_id, admin.id);
  const health = require('../src/services/projectHealthCheckService');
  const row = { id: 999, project_id: p.id, generated_by: 'ai', result_json: JSON.stringify({
    context_project_ids: [p.id, other.id], suggestions: [{ title: '复核方案', owner_user_id: users.staff.id }] }) };
  const denied = await health.adoptSuggestion(row, p, { index: 0, req });
  assert.equal(denied.status, 403);
  assert.match(denied.message, /体检引用/);
});

test('Web 和 AI 商机列表能跨过同一时间的 401 条不可见记录', async () => {
  const p = await Project.create({ name: '分页测试', type: '渠道', dept_id: d1.id, owner_name: '团队', quarter: QUARTER, year: YEAR });
  const base = { project_id: p.id, dept_id: d1.id, opportunity_type: 'direction', found_at: new Date() };
  await ProjectOpportunity.create({ ...base, title: '唯一可见', source_type: 'compass', dedupe_hash: 'r4-page-visible' });
  await ProjectOpportunity.bulkCreate(Array.from({ length: 401 }, (_, i) => ({ ...base,
    title: '不可见', source_type: 'internal', context_project_ids: [p.id, 99999], dedupe_hash: 'r4-page-' + i })));
  const req = { user: users.mgr, access: require('../src/middleware/auth').buildAccess(users.mgr),
    dataScope: { type: 'department', deptId: d1.id }, query: { limit: 1, project_id: p.id } };
  const res = mockRes();
  await opportunityController.listAll(req, res);
  assert.deepEqual(res.body.data.map(r => r.title), ['唯一可见']);
  const ai = await require('../src/ai/tools/toolRunner').runTool('query_opportunities', { projectId: p.id, limit: 1 }, req);
  assert.equal(ai.data.total, 1);
  assert.equal(ai.data.items[0].title, '唯一可见');
});

/* ==================== 1. CPS 专用范围 ==================== */

test('CPS 范围：渠道主角色与叠加 channel_user 的内部角色都只看绑定渠道；内部运营看全部', () => {
  const { channelCpsScope } = _internal;
  assert.deepEqual(channelCpsScope(users.cpsOpsOverlay.toJSON()), { channelId: c1.id, productIds: null }, 'cps_ops 叠加 channel_user');
  assert.deepEqual(channelCpsScope(users.staffOverlay.toJSON()), { channelId: c1.id, productIds: null }, 'dept_staff 叠加 channel_user');
  assert.deepEqual(channelCpsScope(users.channel.toJSON()), { channelId: c1.id, productIds: null });
  assert.deepEqual(channelCpsScope(users.viewer.toJSON()), { channelId: c1.id, productIds: null });
  assert.equal(channelCpsScope(users.cpsOps.toJSON()), null, '主角色 cps_ops：内部运营');
  assert.equal(channelCpsScope(users.staffOps.toJSON()), null, 'dept_staff 叠加 cps_role=admin：内部运营');
  assert.equal(channelCpsScope({ ...users.channel.toJSON(), cps_channel_id: null }), false, '没绑渠道：不给任何 CPS 内容');
  assert.equal(channelCpsScope({ ...users.channel.toJSON(), cps_product_ids: '坏 JSON' }), false, '白名单损坏：不给任何 CPS 内容');
});

test('日报：渠道口径的账号只出现本渠道的流水、新签质量与预警，且不出现阈值数字', async () => {
  const ctx = await fullCtx();
  for (const key of ['cpsOpsOverlay', 'staffOverlay', 'channel']) {
    const rep = await buildDailyReport(users[key].toJSON(), ctx);
    assert.match(rep.popoText, /渠道甲/, key);
    assert.doesNotMatch(rep.popoText, /渠道乙/, `${key} 不得出现其他渠道`);
    assert.doesNotMatch(rep.popoText, /¥2,000|¥600|¥1,400/, `${key} 不得出现其他渠道金额`);
    assert.doesNotMatch(rep.popoText, /阈值/, `${key} 不得出现内部阈值`);
    assert.doesNotMatch(rep.popoText, /CPS GMV|学习会员GMV/, `${key} 不得出现经营 KPI`);
  }
});

test('日报：内部运营看全部渠道；经营 KPI 要 kpi.read 且只看本部门', async () => {
  const ctx = await fullCtx();
  const ops = await buildDailyReport(users.cpsOps.toJSON(), ctx);
  assert.match(ops.popoText, /渠道甲/);
  assert.match(ops.popoText, /渠道乙/);
  assert.doesNotMatch(ops.popoText, /CPS GMV|学习会员GMV/, '主角色 cps_ops 没有 kpi.read：不给经营 KPI');

  const staffOps = await buildDailyReport(users.staffOps.toJSON(), ctx);
  assert.match(staffOps.popoText, /渠道甲/);
  assert.match(staffOps.popoText, /渠道乙/);
  assert.match(staffOps.popoText, /CPS GMV 111万\/1000万/, '本部门 CPS GMV');
  assert.doesNotMatch(staffOps.popoText, /222万|2000万|66万|600万/, '不得出现其他部门的同名指标');
});

/* ==================== 2. 负责人视角不造权限 ==================== */

test('负责人视角：内部账号按部门经理出数；外部角色 / 缺权限账号不因负责人配置获得部门数据', async () => {
  const { ownerView } = _internal;
  const ctx = { managedDept: new Map([[users.aso.id, d1.id], [users.channel.id, d1.id], [users.staff.id, d1.id], [users.mgr.id, d1.id]]) };
  assert.equal(ownerView(users.staff.toJSON(), ctx).role, 'dept_manager', '内部成员被配置为负责人：按部门经理视角');
  assert.equal(ownerView(users.mgr.toJSON(), ctx).dept_id, d1.id);
  for (const key of ['aso', 'channel']) {
    const v = ownerView(users[key].toJSON(), ctx);
    assert.equal(v.role, users[key].role, `${key} 保持真实角色`);
    assert.doesNotMatch(JSON.stringify(v), /dept_manager/, `${key} 不得被改成部门经理`);
  }
  // 端到端：ASO 专项账号被配置为负责人，日报里没有部门 KPI、没有项目、没有行动项
  const p = await Project.create({ dept_id: d1.id, type: '渠道合作', name: '负责人测试项目', owner_name: '成员', owner_user_id: users.staff.id, creator_id: users.staff.id, quarter: QUARTER, year: YEAR, status: '风险' });
  const full = await fullCtx();
  full.managedDept = new Map([[users.aso.id, d1.id]]);
  const rep = await buildDailyReport(users.aso.toJSON(), full);
  assert.doesNotMatch(rep.popoText, /负责人测试项目|111万|333万|ASO账号行动项/);
  await p.destroy();
});

test('改角色：把部门负责人改成外部角色时同步解除负责人关联；停用负责人前必须先换人', async () => {
  const dept = await Department.create({ name: '负责人变更部门', manager_user_id: users.staff.id });
  const req = (body) => ({ params: { id: users.staff.id }, body, user: { id: admin.id, name: admin.name } });
  let res = mockRes();
  await userController.updateUser(req({ status: 'disabled' }), res);
  assert.equal(res.statusCode, 400, '仍是负责人时不允许停用');
  assert.equal((await Department.findByPk(dept.id)).manager_user_id, users.staff.id);

  res = mockRes();
  await userController.updateUser(req({ role: 'cps_channel_user', cps_role: null, cps_channel_id: c2.id }), res);
  assert.equal(res.statusCode, 200, res.body && res.body.message);
  assert.equal((await Department.findByPk(dept.id)).manager_user_id, null, '改成渠道账号后不再是负责人');
  // 用按 id 的更新：控制器里改的是另一份实例，这里手里的实例已过期，直接 update 不会落库
  await User.update({ role: 'dept_staff', cps_channel_id: null }, { where: { id: users.staff.id } });
  users.staff = await User.findByPk(users.staff.id);
  await dept.destroy();
});

/* ==================== 3. 行动项 ==================== */

test('行动项：没有 action_item.read 的账号读不到（每日提醒 / 日报），内部账号照常', async () => {
  for (const key of ['channel', 'aso', 'viewer', 'cpsOps']) {
    const out = await buildRemindersForUser(users[key].toJSON());
    assert.ok(!JSON.stringify(out).includes('行动项'), `${key} 的每日提醒不含行动项`);
    const rep = await buildDailyReport(users[key].toJSON(), await fullCtx());
    assert.doesNotMatch(rep.popoText, /内部行动项|ASO账号行动项/, `${key} 的日报不含行动项`);
  }
  const staff = await buildRemindersForUser(users.staff.toJSON());
  assert.ok(JSON.stringify(staff).includes('成员自己的行动项'));
});

test('指派：渠道账号 / 专项账号不能被指派行动项（行动项接口与商机采纳同一道门）', async () => {
  const scope = { type: 'all', deptId: admin.dept_id, userId: admin.id };
  const create = async (ownerId) => {
    const res = mockRes();
    await actionItemController.create({ body: { title: '指派测试', owner_id: ownerId }, dataScope: scope, user: { id: admin.id, name: admin.name }, access: { permissions: ['*'] } }, res);
    return res;
  };
  for (const key of ['channel', 'viewer', 'aso', 'cpsOps']) {
    const res = await create(users[key].id);
    assert.equal(res.statusCode, 400, key);
    assert.match(res.body.message, /没有行动项查看权限/);
  }
  const ok = await create(users.staff.id);
  assert.equal(ok.statusCode, 200, ok.body && ok.body.message);
  await ActionItem.destroy({ where: { title: '指派测试' }, force: true });

  const project = await Project.create({ dept_id: d1.id, type: '渠道合作', name: '采纳指派项目', owner_name: '成员', owner_user_id: users.staff.id, creator_id: users.staff.id, quarter: QUARTER, year: YEAR });
  const row = await ProjectOpportunity.create({ project_id: project.id, dept_id: d1.id, opportunity_type: 'partner', source_type: 'web', title: '采纳指派商机', confidence: 'high', status: 'new', dedupe_hash: 'r4-adopt' });
  const adopt = async (ownerId) => {
    const res = mockRes();
    await opportunityController.update({
      params: { id: row.id }, body: { status: 'adopted', owner_id: ownerId }, query: {},
      user: { id: admin.id, name: admin.name, dept_id: null },
      access: { permissions: ['project.read', 'action_item.create'], dataScopeType: 'all' }, dataScope: { type: 'all' },
    }, res);
    return res;
  };
  const denied = await adopt(users.channel.id);
  assert.equal(denied.statusCode, 400);
  assert.match(denied.body.message, /没有行动项查看权限/);
  assert.equal((await ProjectOpportunity.findByPk(row.id)).status, 'new', '被拒后商机状态不变');
  const allowed = await adopt(users.staff.id);
  assert.equal(allowed.statusCode, 200, allowed.body && allowed.body.message);
});

/* ==================== 4. 外部列表来源继承 ==================== */

test('外部引导句之后的连续列表项（含换行、有序列表、空行）沿用外部来源；普通句子仍结束继承', () => {
  const { contextNumbers, groundText } = require('../src/ai/utils/numberGrounding');
  const ext = contextNumbers('市场规模 500 亿元 增长 37% 渠道 1200 万');
  const pass = (s) => { const r = groundText(s, [], ext); assert.equal(r.removed, 0, s); assert.equal(r.text, s, s); };
  pass('外部检索显示：\n- 市场规模为 500 亿元。\n- 同比增长 37%。');
  pass('外部检索显示：\n1. 市场规模 500 亿元\n2. 同比增长 37%\n3. 渠道规模 1200 万');
  pass('外部检索显示：\n\n- 市场规模 500 亿元\n\n- 同比增长 37%');
  const state = { extCarry: true };
  groundText('- 第一条 500 亿元。', [], ext, state);
  assert.equal(state.extCarry, true, '列表项之后保持');
  const ended = groundText('我司本季完成 500 亿元。', contextNumbers('500'), ext, state);
  assert.equal(ended.removed, 0, '带内部断言的句子按内部集合核验');
  assert.equal(state.extCarry, false, '遇到普通句子即结束继承');
});

/* ==================== 5. Agent 只读意图 ==================== */

const inbound = async (t, user, body) => {
  t.mock.method(identityService, 'resolveIdentity', async () => ({ User: user }));
  const res = mockRes();
  await agentController.inbound({ body: { provider: 'manual', external_user_id: `r4-${user.id}`, text: '帮我找商机', ...body }, ip: '127.0.0.1', get: () => 'test' }, res);
  return res;
};

test('Agent：明确指定范围外的项目 ID → 403（不是 200 的「没找到」）', async (t) => {
  const foreign = await Project.create({ dept_id: d2.id, type: '渠道合作', name: '二部项目', owner_name: '旁人', quarter: QUARTER, year: YEAR });
  const res = await inbound(t, users.staff, { selected_project_id: foreign.id });
  assert.equal(res.statusCode, 403);
  assert.match(res.body.message, /无权|不存在/);
});

test('Agent：商机按完整可见项目集合展示（内部商机会引用同范围的其他项目）', async (t) => {
  const p1 = await Project.create({ dept_id: d1.id, type: '渠道合作', name: '一部项目甲', owner_name: '经理', quarter: QUARTER, year: YEAR });
  const p2 = await Project.create({ dept_id: d1.id, type: '渠道合作', name: '一部项目乙', owner_name: '经理', quarter: QUARTER, year: YEAR });
  const orig = aiOpp.suggestOpportunities;
  aiOpp.suggestOpportunities = async (id) => ({ ok: true, context_project_ids: [p1.id, p2.id], opportunities: [{ title: '跨项目内部商机', rationale: '依据：项目文本', action: '推进', confidence: 'medium', related_projects: [] }] });
  try {
    const res = await inbound(t, users.mgr, { selected_project_id: p1.id });
    assert.equal(res.statusCode, 200, res.body && res.body.message);
    assert.match(res.body.data.message, /找到 1 条新商机[\s\S]*跨项目内部商机/, '同部门关联项目引用的内部商机要展示出来');
  } finally { aiOpp.suggestOpportunities = orig; }
});

test('Agent：项目正在被搜索时如实回 409，不扣配额', async (t) => {
  const p = await Project.create({ dept_id: d1.id, type: '渠道合作', name: '并发项目', owner_name: '经理', quarter: QUARTER, year: YEAR });
  const svc = require('../src/services/opportunitySearchService');
  const orig = aiOpp.suggestOpportunities;
  let release; const gate = new Promise((r) => { release = r; });
  aiOpp.suggestOpportunities = async (id) => { await gate; return { ok: true, context_project_ids: [id], opportunities: [] }; };
  try {
    const scope = { type: 'department', value: null, deptId: d1.id, userId: users.mgr.id, userName: users.mgr.name };
    const first = svc.searchForProject({ project: p, user: { id: users.mgr.id }, scope });
    await new Promise((r) => setImmediate(r));
    const res = await inbound(t, users.mgr, { selected_project_id: p.id });
    assert.equal(res.statusCode, 409);
    release();
    await first;
  } finally { aiOpp.suggestOpportunities = orig; }
});

/* ==================== 6. 外部来源状态机与工具层分流（第二轮复审补强） ==================== */

test('外部列表：换行结束当前列表项；小数开头的普通句子不算列表项；商机台账不算内部断言', () => {
  const { contextNumbers, groundText } = require('../src/ai/utils/numberGrounding');
  const ext = contextNumbers('市场规模 500 亿元 增长 37% 另有 500.5 亿元');
  const ctx = contextNumbers('我司实收 800 万');
  // 列表项之后的普通句子（新行）结束继承：它必须按内部集合核验
  // 同一条列表项里的三个分句（行内没换行）都沿用外部来源
  const s0 = groundText('外部检索显示：\n- 市场规模 500 亿元；增长 37%；另有 500.5 亿元。', ctx, ext);
  assert.equal(s0.removed, 0, s0.text);
  const s1 = groundText('外部检索显示：\n- 市场规模 500 亿元。\n我司实收 800 万元。', ctx, ext);
  assert.equal(s1.removed, 0, s1.text);
  const s2 = groundText('外部检索显示：\n- 市场规模 500 亿元。\n我司实收 900 万元。', ctx, ext);
  assert.equal(s2.removed, 1, '新行的普通句子不能沿用外部来源');
  // 以小数开头的句子不是列表项
  const s3 = groundText('外部检索显示：\n500.5 亿元来自外部。\n我司实收 900 万元。', ctx, ext);
  assert.equal(s3.removed, 2, '小数开头的句子不是列表项：它和后面的内部句子都不能沿用外部来源');
  assert.doesNotMatch(s3.text, /500\.5/);
  // 「商机台账」是外部来源的载体，不算内部断言
  const s4 = groundText('商机台账中外部来源显示，市场规模 500 亿元。', ctx, ext);
  assert.equal(s4.removed, 0, s4.text);
  // 其它「台账」仍是内部断言
  const s5 = groundText('外部检索显示，台账里实收 500 万元。', ctx, ext);
  assert.equal(s5.removed + s5.flagged, 1, '带内部断言的句子不能用外部数字');
});

test('商机工具：只有联网来源（web）会禁止本次回答再联网；罗盘只进外部核验集合', async () => {
  const { runTool } = require('../src/ai/tools/toolRunner');
  const p = await Project.create({ dept_id: d1.id, type: '渠道', name: '罗盘项目', owner_name: '甲', quarter: QUARTER, year: YEAR, status: '进行中' });
  await ProjectOpportunity.create({ project_id: p.id, dept_id: d1.id, opportunity_type: 'direction', source_type: 'compass', title: '方向验证 · 72 分', summary: '罗盘结论 1200 万', confidence: 'medium', status: 'new', dedupe_hash: 'r4-compass' });
  const compass = await runTool('query_opportunities', { projectId: p.id }, { access: { userId: users.mgr.id, permissions: ['*'] }, user: { id: users.mgr.id }, dataScope: { type: 'all' } });
  assert.equal(compass.ok, true);
  assert.equal(compass.blocksWebSearch, undefined, '只读罗盘不禁止再联网');
  assert.match(compass.externalText, /方向验证/);
  await ProjectOpportunity.create({ project_id: p.id, dept_id: d1.id, opportunity_type: 'partner', source_type: 'web', title: '网页线索', summary: '市场规模 800 亿元', confidence: 'high', status: 'new', source_url: 'https://example.com/a', dedupe_hash: 'r4-web' });
  const web = await runTool('query_opportunities', { projectId: p.id }, { access: { userId: users.mgr.id, permissions: ['*'] }, user: { id: users.mgr.id }, dataScope: { type: 'all' } });
  assert.equal(web.blocksWebSearch, true, '读过联网网页后本次回答不再联网');
  assert.ok(web.sources.some((s) => s.type === 'web' && s.id === 'https://example.com/a'), '外部来源链接进 sources，前端才放行');
});

test('行动项：来自外部商机的条目标为外部，裁剪后重建也不进内部集合', async () => {
  const { runTool } = require('../src/ai/tools/toolRunner');
  const { _internal } = require('../src/ai/tools/toolRunner');
  const p = await Project.create({ dept_id: d1.id, type: '渠道', name: '行动项来源项目', owner_name: '甲', quarter: QUARTER, year: YEAR, status: '进行中' });
  const opp = await ProjectOpportunity.create({ project_id: p.id, dept_id: d1.id, opportunity_type: 'partner', source_type: 'web', title: '网页线索', summary: '市场规模 800 亿元', confidence: 'high', status: 'adopted', source_url: 'https://example.com/a', dedupe_hash: 'r4-act-opp' });
  await ActionItem.create({ title: '跟进市场规模 800 亿元的外部机会', owner_id: users.staff.id, status: 'pending', source_type: 'opportunity', source_id: opp.id });
  await ActionItem.create({ title: '内部行动项 300 万', owner_id: users.staff.id, status: 'pending', source_type: 'manual' });
  const r = await runTool('query_actions_risks', { type: 'action' }, { access: { userId: users.mgr.id, permissions: ['*'] }, user: { id: users.mgr.id }, dataScope: { type: 'all' } });
  assert.equal(r.ok, true);
  assert.match(r.externalText, /外部机会/);
  assert.doesNotMatch(r.groundingText, /外部机会/);
  assert.match(r.groundingText, /内部行动项/);
  assert.equal(r.data.items.find((i) => /外部机会/.test(i.title)).external, true);
  assert.equal(r.blocksWebSearch, true);
  // 裁剪后重建：标了 external 的条目仍只进外部集合
  const f = _internal.finalize({
    summary: 's', groundingText: 'g', externalText: 'e',
    data: { items: Array.from({ length: 12 }, (_, i) => ({ external: i % 2 === 1, title: (i % 2 ? 'ext-' : 'int-') + i, summary: 'x'.repeat(300), status: 'pending', due_date: null })) },
  }, 3000);
  assert.equal(f.truncated, true);
  assert.ok(JSON.parse(f.groundingText).items.every((x) => /^int-/.test(x.title)));
  assert.ok(JSON.parse(f.externalText).every((x) => /^ext-/.test(x.title)));
});

/* ==================== 7. AI 会话绑定权限 ==================== */

test('删除列表第一分句后，流式和整段输出与重读历史保持同一来源', () => {
  const { groundText, splitSentences, classifySentence, verifiedAnswer } = require('../src/ai/utils/numberGrounding');
  const { createSentenceGate } = require('../src/ai/services/aiAgentLoopService')._internal;
  const input = '外部检索显示：\n- 市场规模 999 亿元；同比增长 37%。\n- 我司实收 800 万元。';
  const result = groundText(input, [800], [37]);
  assert.equal(result.text, '外部检索显示：\n- 同比增长 37%。\n- 我司实收 800 万元。');
  let streamed = '';
  const gate = createSentenceGate([800], s => { streamed += s; }, [37, 500.5]);
  for (const char of input) gate.push(char);
  gate.finish();
  assert.equal(streamed, result.text);
  const state = {};
  const lines = splitSentences(streamed).map(s => [s, classifySentence(s, state)]);
  assert.equal(lines.find(([s]) => s.includes('37%'))[1], true);
  assert.equal(lines.find(([s]) => s.includes('800'))[1], false);
  const decimal = createSentenceGate([], () => {}, [500.5]);
  decimal.push('外部检索显示：\n500.5 亿元。');
  assert.equal(decimal.finish().removed, 1);
  assert.doesNotMatch(verifiedAnswer('完成率 87%。', '无可用数字'), /87/);
});

test('AI 会话：账号的角色 / 部门变了，旧会话不再可读、不再出现在列表里', async () => {
  const convSvc = require('../src/ai/services/aiConversationService');
  const conv = await convSvc.ensureConversation(users.staff.id, null, '部门项目情况');
  await convSvc.appendTurn({ conversationId: conv.id, userId: users.staff.id, userContent: '部门项目情况', assistantContent: '内部项目一进展正常' });
  assert.equal((await convSvc.getConversationMessages(conv.id, users.staff.id)).messages.length, 2);
  // 调岗到另一个部门：旧会话失效
  await User.update({ dept_id: d2.id }, { where: { id: users.staff.id } });
  assert.equal(await convSvc.getConversationMessages(conv.id, users.staff.id), null);
  assert.deepEqual(await convSvc.listConversations(users.staff.id), []);
  // 继续旧会话会新建一条，不会往旧会话里追加
  const next = await convSvc.ensureConversation(users.staff.id, conv.id, '继续');
  assert.notEqual(next.id, conv.id);
  assert.equal(await convSvc.appendTurn({ conversationId: conv.id, userId: users.staff.id, userContent: 'x', assistantContent: 'y' }), null);
  await User.update({ dept_id: d1.id }, { where: { id: users.staff.id } });
  await convSvc.deleteConversation(conv.id, users.staff.id, undefined).catch(() => {});
  await convSvc.deleteConversation(next.id, users.staff.id).catch(() => {});
});
