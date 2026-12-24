/**
 * 2026-10 主动能力升级 —— 数据库行为测试（内存 SQLite，全部 LLM / 外发 mock）
 *  · 调用日志：截断算失败；流式落日志
 *  · 业务负责人路由：预测告警 / CPS 告警只发给负责人，不再「管理员全收」
 *  · 项目更新日志：编辑保存写日志；审计回填幂等
 *  · AI 个人提醒：每人每天一行、LLM 每天一次、已读回写
 *  · 项目体检：规则兜底、契约字段、转行动项一次、反馈进 ai_feedback、每日上限 429
 *  · 周度洞察：规则草稿 → 管理员确认分发 → 行动项 + 站内通知；重复确认 409
 *  · 提醒效果统计；闭环页权限
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.AUDIT_MODE = '1';
process.env.GROWTH_PUSH_TARGET_USERNAME = 'pu_target';
process.env.HEALTH_CHECK_DAILY_LIMIT_PER_USER = '3';
// 兜底：任何漏 mock 的调用都打到一个不存在的地址，绝不触达本机 ai-gateway
process.env.AI_LLM_BASE_URL = 'http://127.0.0.1:9';
delete process.env.AI_LLM_API_KEY;

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const axios = require('axios');

const models = require('../src/models');
const {
  sequelize, Department, User, Project, ProjectUpdateLog, AiCallLog, Notification, ActionItem, AiFeedback,
  AiUserDigest, AiUserDigestItem, ProjectHealthCheck, WeeklyInsight, ProjectOpportunity,
} = models;
const notificationService = require('../src/services/notificationService');
const llm = require('../src/ai/services/aiLLMProvider');

let dept1; let dept2; let target; let dupAdmin; let iris; let mgr1; let staff; let channelUser; let project;
const notifyCalls = [];
const origNotify = notificationService.notify;

test.before(async () => {
  await sequelize.sync({ force: true });
  dept1 = await Department.create({ name: '拓展组-PU' });
  dept2 = await Department.create({ name: '运营组-PU' });
  const pw = 'x'.repeat(20);
  target = await User.create({ username: 'pu_target', name: '袁博', role: 'admin', status: 'active', password_hash: pw, email: 't@example.invalid' });
  dupAdmin = await User.create({ username: 'pu_admin', name: '袁博', role: 'admin', status: 'active', password_hash: pw });
  iris = await User.create({ username: 'pu_iris', name: '刘姿婷', role: 'admin', cps_role: 'admin', dept_id: dept2.id, status: 'active', password_hash: pw });
  mgr1 = await User.create({ username: 'pu_mgr1', name: '商露珊', role: 'dept_manager', dept_id: dept1.id, status: 'active', password_hash: pw });
  staff = await User.create({ username: 'pu_staff', name: '苏泽鸿', role: 'dept_staff', dept_id: dept2.id, cps_role: 'admin', status: 'active', password_hash: pw });
  channelUser = await User.create({ username: 'pu_channel', name: '渠道', role: 'cps_channel_user', cps_channel_id: 1, dept_id: dept2.id, status: 'active', password_hash: pw });
  project = await Project.create({
    dept_id: dept1.id, type: '渠道合作', name: '体检样本项目', owner_name: '商露珊', owner_user_id: mgr1.id,
    goal: 'GMV目标100万', weekly_progress: '[10/01] 推进合同', status: '风险', quarter: `Q${Math.floor(new Date().getMonth() / 3) + 1}`, year: new Date().getFullYear(),
    risk_desc: '法务审批慢', next_action: '约法务过合同', creator_id: mgr1.id,
  });
  notificationService.notify = async (ids, evt) => { notifyCalls.push({ ids: [...ids], evt }); return { inapp: ids.length }; };
});
test.after(async () => { notificationService.notify = origNotify; await sequelize.close(); });

// 隔离实例：只为本用例加载一份带测试 key 的 provider，用完把缓存还原成原实例——
// 其余模块后续 require 拿到的必须是测试顶部那份（才能被 mock），绝不能拿到带 key 的这份去真连网关
function freshProvider(env) {
  const p = require.resolve('../src/ai/services/aiLLMProvider');
  const saved = require.cache[p];
  delete require.cache[p];
  Object.assign(process.env, env);
  try { return require(p); } finally { require.cache[p] = saved; }
}

test('调用日志：结构化任务 finish_reason=length 记失败并抛错；流式调用结束后落日志', async () => {
  const oldPost = axios.post;
  const oldKey = process.env.AI_LLM_API_KEY;
  try {
    const provider = freshProvider({ AI_LLM_API_KEY: 'test-key-not-real' });
    axios.post = async () => ({ data: { choices: [{ message: { content: '{"items":[{"a":1' }, finish_reason: 'length' }], usage: { completion_tokens: 2048 } } });
    await assert.rejects(provider.chatJSON({ prompt: 'x', taskType: 'pu_truncate' }), /截断/);
    const row = await AiCallLog.findOne({ where: { task_type: 'pu_truncate' }, raw: true });
    assert.equal(!!row.success, false, '截断必须记 success=0');
    // 自由文本截断不算失败（只标注）
    await provider.chatText({ prompt: 'x', taskType: 'pu_text_trunc' });
    assert.equal(!!(await AiCallLog.findOne({ where: { task_type: 'pu_text_trunc' }, raw: true })).success, true);

    axios.post = async () => ({ data: Readable.from([Buffer.from('data: {"choices":[{"delta":{"content":"你好"}}]}\n\n'), Buffer.from('data: [DONE]\n\n')]) });
    let streamed = '';
    const full = await provider.callStreamWithLog('s', 'u', { taskType: 'pu_stream', userId: target.id }, (c) => { streamed += c; });
    assert.equal(full, '你好'); assert.equal(streamed, '你好');
    const s = await AiCallLog.findOne({ where: { task_type: 'pu_stream' }, raw: true });
    assert.equal(!!s.success, true); assert.equal(s.user_id, target.id);
  } finally {
    axios.post = oldPost;
    if (oldKey === undefined) delete process.env.AI_LLM_API_KEY; else process.env.AI_LLM_API_KEY = oldKey;
  }
});

test('业务负责人路由：公司→推送目标；部门→部门经理（无则上卷）；CPS→CPS 负责人+公司级；纯管理员不在其中', async () => {
  const owners = require('../src/services/businessOwnerService');
  assert.deepEqual(await owners.companyOwnerIds(), [target.id]);
  assert.deepEqual(await owners.deptOwnerIds(dept1.id), [mgr1.id]);
  assert.deepEqual(await owners.deptOwnerIds(dept2.id), [target.id], '运营组没有在职经理 → 上卷公司级');
  const cps = await owners.cpsOwnerIds();
  assert.ok(cps.includes(target.id) && cps.includes(iris.id) && cps.includes(staff.id));
  assert.ok(!cps.includes(dupAdmin.id), '重复的 admin 账号不是 CPS 负责人');
  assert.ok(!cps.includes(channelUser.id));
  assert.deepEqual(await owners.projectOwnerIds(project), [mgr1.id]);
  assert.deepEqual(await owners.projectOwnerIds({ owner_user_id: 9999, dept_id: dept1.id }), [mgr1.id], '负责人失效 → 部门经理');
});

test('预测告警分发：公司级负责人收合并版，部门经理只收本部门那条，其他管理员不收', async () => {
  notifyCalls.length = 0;
  const { _internal } = require('../src/services/forecastAlertService');
  const base = { rule_code: 'PROB_LOW', indicator: 'GMV', metric: 'prob_year', level: 'warning', title: 't', message: 'm', suggestion: '' };
  await _internal.dispatchGroupedAlerts([
    { ...base, id: 1, scope_type: 'company', scope_id: 0 },
    { ...base, id: 2, scope_type: 'dept', scope_id: dept1.id },
    { ...base, id: 3, scope_type: 'dept', scope_id: dept2.id },
  ]);
  const recipients = notifyCalls.flatMap((c) => c.ids);
  assert.ok(!recipients.includes(dupAdmin.id) && !recipients.includes(iris.id), '不再「管理员全收」');
  const toTarget = notifyCalls.filter((c) => c.ids.includes(target.id));
  assert.equal(toTarget.length, 1, '公司级负责人只收一条合并版');
  assert.match(toTarget[0].evt.body, /同时命中/);
  const toMgr = notifyCalls.filter((c) => c.ids.includes(mgr1.id));
  assert.equal(toMgr.length, 1);
  assert.equal(toMgr[0].evt.data.scope_type, 'dept', '部门经理收到的是本部门事件，不是公司合并版');
  // CPS 范围的告警 → CPS 负责人
  notifyCalls.length = 0;
  await _internal.dispatchGroupedAlerts([{ ...base, rule_code: 'CPS_DROP', indicator: 'CPS实收', metric: 'cps_renewal_drop_pct', id: 4, scope_type: 'cps', scope_id: 0 }]);
  const cpsIds = notifyCalls.flatMap((c) => c.ids);
  assert.ok(cpsIds.includes(iris.id) && cpsIds.includes(staff.id) && cpsIds.includes(target.id));
  assert.ok(!cpsIds.includes(dupAdmin.id));
});

test('CPS 预警内部组：CPS 负责人 + 公司级负责人；重复 admin 账号不收', async () => {
  notifyCalls.length = 0;
  const cpsAlert = require('../src/services/cpsAlertService');
  await cpsAlert.notifyAlert({ id: 1, rule_code: 'R', level: 'warning', channel_id: 1, product_id: 2, metric: 'refund_rate', title: 't', message: 'm' });
  const internal = notifyCalls.find((c) => c.evt.title === 't');
  assert.ok(internal.ids.includes(target.id) && internal.ids.includes(iris.id) && internal.ids.includes(staff.id));
  assert.ok(!internal.ids.includes(dupAdmin.id));
  const channel = notifyCalls.find((c) => c.evt.title === 'CPS 预警提醒');
  assert.deepEqual(channel.ids, [channelUser.id]);
});

test('项目更新日志：编辑保存且内容变化才写；审计回填只插缺失、重跑幂等', async () => {
  const svc = require('../src/services/projectUpdateLogService');
  const before = project.toJSON();
  assert.equal(await svc.logProjectEdit(before, { ...before, due_date: '2026-12-31' }), null, '只改截止日不算进展');
  const row = await svc.logProjectEdit(before, { ...before, weekly_progress: '[10/02] 合同已过法务', progress_pct: 40 }, { userId: mgr1.id });
  assert.equal(row.progress_pct, 40);
  assert.equal(row.created_by, mgr1.id);

  const ins = (at, oldV, newV) => sequelize.query(
    "INSERT INTO audit_logs (table_name, record_id, action, operator_id, operator_name, old_values, new_values, created_at) VALUES ('projects', :rid, 'update', :op, 'x', :o, :n, :at)",
    { replacements: { rid: project.id, op: mgr1.id, o: JSON.stringify(oldV), n: JSON.stringify(newV), at: new Date(at) } },
  );
  await ins('2026-09-20T02:00:00Z', { id: project.id, weekly_progress: 'a', status: '进行中' }, { id: project.id, weekly_progress: 'b', status: '进行中' });
  await ins('2026-09-21T02:00:00Z', { id: project.id, due_date: '2026-10-01' }, { id: project.id, due_date: '2026-11-01' }); // 非内容字段
  await ins('2026-09-01T02:00:00Z', { id: project.id, weekly_progress: 'x' }, { id: project.id, weekly_progress: 'y' }); // 早于回填起点
  const first = await svc.backfillFromAudit(sequelize, { since: '2026-09-11' });
  assert.equal(first.inserted, 1);
  const again = await svc.backfillFromAudit(sequelize, { since: '2026-09-11' });
  assert.equal(again.inserted, 0, '重跑不重复插入');
  const log = await ProjectUpdateLog.findOne({ where: { project_id: project.id, update_date: '2026-09-20' }, raw: true });
  assert.equal(log.progress_content, 'b');
});

test('项目编辑接口（PUT /projects/:id）写进展日志', async () => {
  const controller = require('../src/controllers/projectController');
  const fresh = await Project.findByPk(project.id);
  const n0 = await ProjectUpdateLog.count({ where: { project_id: project.id } });
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await controller.updateProject({
    params: { id: project.id },
    body: { weekly_progress: '[10/03] 编辑弹窗保存的进展', updated_at: fresh.updated_at },
    user: { id: target.id, name: '袁博', roleLevel: 0 },
    dataScope: { type: 'all' }, access: { dataScopeType: 'all' },
  }, res);
  assert.equal(res.body.code, 0, JSON.stringify(res.body));
  assert.equal(await ProjectUpdateLog.count({ where: { project_id: project.id } }), n0 + 1);
});

test('AI 个人提醒：每人每天一行；LLM 每天最多一次；输入变化沿用措辞；已读回写且缓存不复活', async () => {
  const ctxSvc = require('../src/ai/services/aiContextService');
  const digest = require('../src/ai/services/aiPersonalDigestService');
  const origCtx = ctxSvc.assembleContext; const origAvail = llm.isAvailable; const origJSON = llm.chatJSON;
  let risk = 'high'; let llmCalls = 0;
  ctxSvc.assembleContext = async () => ({
    pageData: { projects: [{ id: 501, name: '提醒样本' }, { id: 502, name: '第二个' }] },
    derivedSignals: { projectSignals: [{ projectId: 501, riskLevel: risk, riskSources: [{ desc: '卡住' }] }, ...(risk === 'medium' ? [{ projectId: 502, riskLevel: 'high', riskSources: [{ desc: '新风险' }] }] : [])], kpiSignals: [], closureGaps: [] },
  });
  llm.isAvailable = () => true;
  llm.chatJSON = async (o) => { llmCalls += 1; assert.equal(o.maxTokens, 2048); assert.ok(!/summary/.test(o.prompt), '不再向模型要摘要句'); return o.normalize({ items: [{ type: 'project_risk', source_type: 'project', source_id: 501, title: '润色后的标题' }] }); };
  try {
    const user = { id: mgr1.id, role: 'department_manager', deptId: dept1.id, dataScopeType: 'department', dataScopeValue: dept1.id };
    const a = await digest.generateForUser(user, { batch: true });
    assert.equal(a.generated_by, 'ai'); assert.equal(a.items[0].title, '润色后的标题'); assert.ok(a.items[0].id);
    risk = 'medium'; // 规则输入变化 → 缓存失效
    const b = await digest.generateForUser(user);
    assert.equal(llmCalls, 1, '当天已润色过，不再调 LLM');
    assert.equal(b.items.find((i) => i.source_id === 501).title, '润色后的标题', '沿用上午措辞');
    assert.equal(b.items.length, 2);
    assert.equal(await AiUserDigest.count({ where: { user_id: mgr1.id } }), 1, '每人每天一行');
    const itemId = b.items[0].id;
    const r = await digest.markRead(mgr1.id, itemId);
    assert.equal(r.marked, 1);
    assert.equal((await digest.markRead(target.id, itemId)).notFound, true, '不能标记别人的条目');
    const c = await digest.generateForUser(user); // 缓存命中
    assert.equal(c.items.find((i) => i.id === itemId).is_read, true, '缓存命中也要反映已读');
    await digest.markRead(mgr1.id);
    assert.equal(await AiUserDigestItem.count({ where: { user_id: mgr1.id, is_read: false } }), 0);
  } finally { ctxSvc.assembleContext = origCtx; llm.isAvailable = origAvail; llm.chatJSON = origJSON; }
});

test('accessContextForUser：与 injectAccessContext 同口径；渠道账号无 ai.use 返回 null', () => {
  const { accessContextForUser } = require('../src/ai/services/aiPersonalDigestService');
  const mgr = accessContextForUser(mgr1.toJSON());
  assert.equal(mgr.id, mgr1.id);
  assert.equal(mgr.role, 'department_manager');
  assert.equal(mgr.deptId, dept1.id);
  assert.equal(mgr.dataScopeType, 'department');
  assert.equal(mgr.dataScopeValue, dept1.id);
  // 必须带权限清单：aiContextService 按它判断能不能读，没有就默认拒绝
  assert.ok(mgr.permissions.includes('project.read') && mgr.permissions.includes('kpi.read'));
  assert.equal(accessContextForUser(target.toJSON()).dataScopeType, 'all');
  const staffCtx = accessContextForUser(staff.toJSON());
  assert.equal(staffCtx.dataScopeType, 'self');
  assert.ok(staffCtx.permissions.includes('project.read'));
  // 该测试账号叠加了 cps_role=admin：权限清单必须包含叠加出来的 cps.read
  assert.ok(staffCtx.permissions.includes('cps.read'), '叠加的 cps_role 要体现在权限清单里');
  assert.equal(accessContextForUser(channelUser.toJSON()), null);
});

const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const reqFor = (u, extra = {}) => ({
  user: { ...u.toJSON(), roleLevel: u.role === 'admin' ? 0 : u.role === 'dept_manager' ? 1 : 2 },
  access: { role: u.role === 'admin' ? 'super_admin' : u.role === 'dept_manager' ? 'department_manager' : 'department_member', permissions: ['ai.use', 'action_item.create', 'project.read'], dataScopeType: u.role === 'admin' ? 'all' : u.role === 'dept_manager' ? 'department' : 'self' },
  dataScope: { type: u.role === 'admin' ? 'all' : u.role === 'dept_manager' ? 'department' : 'self', deptId: u.dept_id, userId: u.id },
  params: {}, body: {}, query: {},
  ...extra,
});

test('项目体检：LLM 不可用走规则版；契约字段齐全；转行动项只建一次；反馈进 ai_feedback；越权 403；每日上限 429', async () => {
  const ctl = require('../src/controllers/projectHealthCheckController');
  const origAvail = llm.isAvailable;
  llm.isAvailable = () => false;
  try {
    const r0 = res();
    await ctl.latest(reqFor(mgr1, { params: { id: project.id } }), r0);
    assert.equal(r0.body.data, null);

    const r1 = res();
    await ctl.run(reqFor(mgr1, { params: { id: project.id } }), r1);
    assert.equal(r1.body.code, 0, JSON.stringify(r1.body));
    const d = r1.body.data;
    for (const k of ['id', 'project_id', 'created_at', 'model', 'confidence', 'root_cause', 'followthrough', 'extension', 'gap_contribution', 'suggestions', 'feedback', 'stale']) assert.ok(k in d, `缺字段 ${k}`);
    for (const k of ['next_steps', 'knock_on', 'dependencies', 'risks']) assert.ok(Array.isArray(d.extension[k]));
    assert.ok(['last_next_action', 'fulfilled', 'note'].every((k) => k in d.followthrough));
    assert.ok(['amount_wan', 'note'].every((k) => k in d.gap_contribution));
    assert.equal(d.confidence, '低'); assert.equal(d.model, 'rule'); assert.equal(d.stale, false);
    assert.match(d.root_cause, /风险/);
    assert.equal(d.suggestions[0].owner_user_id, mgr1.id, '规则版建议默认指给项目负责人');
    for (const k of ['title', 'owner_user_id', 'owner_name', 'due_date']) assert.ok(k in d.suggestions[0]);

    const a1 = res(); await ctl.adopt(reqFor(mgr1, { params: { id: project.id, checkId: d.id }, body: { suggestion_index: 0 } }), a1);
    assert.equal(a1.body.code, 0); assert.equal(a1.body.data.source_type, 'health_check');
    const a2 = res(); await ctl.adopt(reqFor(mgr1, { params: { id: project.id, checkId: d.id }, body: { suggestion_index: 0 } }), a2);
    assert.equal(a2.body.data.id, a1.body.data.id, '同一条建议只转一次');
    const a3 = res(); await ctl.adopt(reqFor(mgr1, { params: { id: project.id, checkId: d.id }, body: { suggestion_index: 9 } }), a3);
    assert.equal(a3.statusCode, 400);

    const f = res(); await ctl.feedback(reqFor(mgr1, { params: { id: project.id, checkId: d.id }, body: { useful: true } }), f);
    assert.equal(f.body.data.feedback, 'useful');
    assert.equal(await AiFeedback.count({ where: { target_type: 'project_health_check', target_id: d.id, rating: 'useful' } }), 1);
    const fb = res(); await ctl.feedback(reqFor(mgr1, { params: { id: project.id, checkId: d.id }, body: { useful: 'yes' } }), fb);
    assert.equal(fb.statusCode, 400);

    const l = res(); await ctl.latest(reqFor(mgr1, { params: { id: project.id } }), l);
    assert.equal(l.body.data.suggestions[0].action_item_id, a1.body.data.id);

    // 越权：运营组员工看不到拓展组项目
    const x = res(); await ctl.latest(reqFor(staff, { params: { id: project.id } }), x);
    assert.equal(x.statusCode, 403);

    // 项目被改 → stale
    await Project.update({ weekly_progress: '又更新了' }, { where: { id: project.id } });
    const s = res(); await ctl.latest(reqFor(mgr1, { params: { id: project.id } }), s);
    assert.equal(s.body.data.stale, true);

    // 每日上限（测试设 3 次）：已用 1 次，再跑 2 次后第 4 次 429
    for (let i = 0; i < 2; i += 1) { const r = res(); await ctl.run(reqFor(mgr1, { params: { id: project.id } }), r); assert.equal(r.body.code, 0); }
    const over = res(); await ctl.run(reqFor(mgr1, { params: { id: project.id } }), over);
    assert.equal(over.statusCode, 429);
  } finally { llm.isAvailable = origAvail; }
});

test('项目体检：LLM 输出按 schema 收窄（编造负责人置空、过去日期置空），思考模型 + 中档思考', async () => {
  const svc = require('../src/services/projectHealthCheckService');
  const origAvail = llm.isAvailable; const origJSON = llm.chatJSON;
  let opts = null;
  llm.isAvailable = () => true;
  llm.chatJSON = async (o) => { opts = o; return o.normalize({ root_cause: '法务审批卡住合同', suggestions: [{ title: '约法务', owner_user_id: mgr1.id, due_date: '2020-01-01' }, { title: '编造的人', owner_user_id: 424242 }], confidence: '中' }); };
  try {
    const row = await svc.runCheck(await Project.findByPk(project.id), { scope: { type: 'all' }, userId: target.id, trigger: 'manual' });
    assert.equal(opts.model, 'cn/kimi-k3.1-pro-highspeed');
    assert.equal(opts.reasoningEffort, 'medium');
    assert.equal(opts.taskType, 'project_health_check');
    const payload = JSON.parse(opts.prompt);
    assert.ok(payload.candidate_owners.some((c) => c.id === mgr1.id), '候选负责人带 ID');
    assert.ok(Array.isArray(payload.update_logs) && payload.update_logs.length > 0, '喂了更新日志');
    const shown = await svc.present(row, await Project.findByPk(project.id));
    assert.equal(shown.generated_by, 'ai');
    assert.equal(shown.suggestions[0].owner_user_id, mgr1.id);
    assert.equal(shown.suggestions[0].due_date, null, '过去日期置空');
    assert.equal(shown.suggestions[1].owner_user_id, null, '编造的负责人置空');
  } finally { llm.isAvailable = origAvail; llm.chatJSON = origJSON; }
});

test('周度洞察：规则草稿 → 确认分发（行动项+站内通知给负责人）→ 再确认 409；驳回', async () => {
  const svc = require('../src/services/weeklyInsightService');
  const ctl = require('../src/controllers/insightController');
  const origAvail = llm.isAvailable;
  llm.isAvailable = () => false;
  notifyCalls.length = 0;
  try {
    const row = await svc.generate();
    assert.equal(row.status, 'pending');
    const shown = svc.present(row);
    assert.equal(shown.actions.length, 3);
    assert.ok(shown.attribution_chain.length >= 1);
    const n0 = await ActionItem.count({ where: { source_type: 'weekly_insight' } });
    const r = res(); await ctl.confirmWeekly(reqFor(target, { params: { id: row.id }, body: { action_indexes: [0, 1] } }), r);
    assert.equal(r.body.code, 0, JSON.stringify(r.body));
    assert.equal(await ActionItem.count({ where: { source_type: 'weekly_insight' } }), n0 + 2);
    assert.ok(notifyCalls.some((c) => c.evt.type === 'weekly_insight' && c.evt.channels.includes('inapp')));
    const again = res(); await ctl.confirmWeekly(reqFor(target, { params: { id: row.id } }), again);
    assert.equal(again.statusCode, 409);
    const regen = await svc.generate();
    assert.equal(regen.status, 'distributed', '已分发的周不被覆盖');
    await WeeklyInsight.update({ status: 'pending' }, { where: { id: row.id } });
    const d = res(); await ctl.dismissWeekly(reqFor(target, { params: { id: row.id } }), d);
    assert.equal(d.body.data.status, 'dismissed');
  } finally { llm.isAvailable = origAvail; }
});

test('提醒效果统计与闭环页：按类型给已读/反馈/采纳率；员工无权看闭环页', async () => {
  const eff = require('../src/services/reminderEffectivenessService');
  await Notification.bulkCreate([
    { user_id: target.id, type: 'work_reminder', title: 'a', read_at: new Date() },
    { user_id: target.id, type: 'work_reminder', title: 'b', feedback: 'useful', read_at: new Date() },
    { user_id: dupAdmin.id, type: 'work_reminder', title: 'c' },
    { user_id: iris.id, type: 'forecast_alert', title: 'd' },
  ]);
  const rows = await eff.stats({ since: new Date(Date.now() - 86400000) });
  const wr = rows.find((r) => r.type === 'work_reminder');
  assert.equal(wr.sent, 3); assert.equal(wr.read, 2); assert.equal(wr.adopted, 1);
  assert.equal(wr.read_rate, 66.7);
  assert.equal(rows.find((r) => r.type === 'forecast_alert').read_rate, 0);
  assert.ok(rows.find((r) => r.type === 'health_check'), '体检也计入');
  const scoped = await eff.stats({ since: new Date(Date.now() - 86400000), userIds: [iris.id] });
  assert.deepEqual(scoped.map((r) => r.type).filter((t) => t !== 'personal_digest'), ['forecast_alert']);

  const ctl = require('../src/controllers/insightController');
  const denied = res(); await ctl.loop(reqFor(staff), denied);
  assert.equal(denied.statusCode, 403);
  const ok = res(); await ctl.loop(reqFor(target, { query: { days: '30' } }), ok);
  assert.equal(ok.body.code, 0);
  assert.deepEqual(ok.body.data.stages.map((s) => s.key), ['insight', 'action', 'done', 'moved']);
  assert.ok(ok.body.data.by_source.some((s) => s.source === 'health_check'));
  const mgr = res(); await ctl.loop(reqFor(mgr1), mgr);
  assert.equal(mgr.body.code, 0, '部门经理可看本部门闭环');
  const st = res(); await ctl.reminderStats(reqFor(mgr1, { query: { days: '7' } }), st);
  assert.equal(st.body.code, 0);
});

test('日报主动板块：本周新商机进日报；7 天未处理商机只提醒项目负责人（每周首个工作日）', async () => {
  const blocks = require('../src/services/proactiveDigestBlocks');
  const ctx = { quarter: project.quarter, year: project.year };
  await ProjectOpportunity.create({ project_id: project.id, dept_id: dept1.id, opportunity_type: 'partner', source_type: 'web', title: '本周新线索', dedupe_hash: 'pu1', found_at: new Date() });
  const old = new Date(Date.now() - 10 * 86400000);
  await ProjectOpportunity.create({ project_id: project.id, dept_id: dept1.id, opportunity_type: 'channel', source_type: 'web', title: '放了 10 天', dedupe_hash: 'pu2', found_at: old });
  const monday = '2026-10-12';
  const forOwner = await blocks.buildBlocks({ id: mgr1.id }, ctx, { projectScope: { dept_id: dept1.id }, today: monday });
  assert.ok(forOwner.some((b) => b.icon === '🧲'));
  const pending = forOwner.find((b) => b.icon === '⏳');
  assert.ok(pending, '负责人收到待跟进提醒');
  assert.equal(pending.signals[0].sev, 5);
  const forOther = await blocks.buildBlocks({ id: target.id }, ctx, { projectScope: {}, today: monday });
  assert.ok(!forOther.some((b) => b.icon === '⏳'), '非负责人不收待跟进提醒');
  const tuesday = await blocks.buildBlocks({ id: mgr1.id }, ctx, { projectScope: { dept_id: dept1.id }, today: '2026-10-13' });
  assert.ok(!tuesday.some((b) => b.icon === '⏳'), '只在每周首个工作日提醒');
  assert.ok(forOwner.some((b) => b.icon === '🩺'), '本周体检一行');
});

test('迁移 020：两条都注册在末尾，前缀正确', () => {
  const list = require('../src/migrations/migrations');
  const ids = list.map((m) => m.id);
  assert.ok(ids.includes('020_proactive_project_update_log_backfill'));
  assert.ok(ids.includes('020_proactive_digest_index'));
  assert.ok(ids.indexOf('020_proactive_project_update_log_backfill') > ids.indexOf('018_notifications_feedback'));
});

test('健康检查表与洞察表由 sync 建出', async () => {
  assert.ok(await ProjectHealthCheck.count() >= 1);
  assert.ok(await WeeklyInsight.count() >= 1);
});
