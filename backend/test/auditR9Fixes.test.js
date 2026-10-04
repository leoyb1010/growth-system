/**
 * 第九轮审计（2026-09-11）回归：
 *  - M-1 AI 动作按 id 读项目必须过数据范围
 *  - M-2 审计流水对无 CPS 敏感权限的角色抹掉成本列
 *  - M-3 渠道侧预警正文不带阈值
 *  - L-1 Agent 外部身份不许被改绑到别的账号
 *  - L-5 登录先比密码再报账号状态
 *  - 研究台 source_url 只收 http(s)
 *  - 只读观察者的产品字典不带 unit_price
 *  - 工作日报 POPO 明确失败后当天允许补发一次（unknown 不补）
 *  - 模型 year 默认值跟随当前年
 *  - 预测启动补偿在 18:30 之前只刷快照
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-audit-r9-0123456789abcdef';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const models = require('../src/models');
const { sequelize, User, Department, Project, Kpi, QuarterArchive, CpsProduct, NotificationDelivery, AgentIdentity } = models;

function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

test.before(async () => {
  await sequelize.sync({ force: true });
});
test.after(async () => { await sequelize.close(); });

test('year 默认值跟随当前年（Kpi / Project / QuarterArchive），不再写死 2026', () => {
  const y = new Date().getFullYear();
  assert.equal(Project.build({ dept_id: 1, name: 'x', quarter: 'Q1' }).year, y);
  assert.equal(Kpi.build({ dept_id: 1, quarter: 'Q1', indicator_name: 'GMV' }).year, y);
  assert.equal(QuarterArchive.build({ module: 'kpis', quarter: 'Q1', archived_by: 1 }).year, y);
});

test('M-3 渠道侧预警 message 只留指标与实测值，不再透出阈值', () => {
  const { __private } = require('../src/controllers/cpsController');
  const row = { id: 1, metric: 'refund_rate', metric_value: 0.1234, threshold_value: 0.1, rule_code: 'R1', message: 'refund_rate=0.1234, 阈值>=0.1' };
  const channelReq = { access: { dataScopeType: 'cps_channel' } };
  const out = __private.stripAlertInternalForChannel(channelReq, [row])[0];
  assert.equal(out.message, 'refund_rate=0.1234');
  assert.equal(out.threshold_value, undefined);
  assert.equal(out.rule_code, undefined);
  const internal = __private.stripAlertInternalForChannel({ access: { role: 'admin' } }, [row])[0];
  assert.equal(internal.message, row.message);
});

test('M-2 审计流水：cps_* 表的成本列对无敏感权限的调用方抹成 null，非 CPS 表不动', () => {
  const { _internal } = require('../src/controllers/auditLogController');
  const row = {
    table_name: 'cps_pay_channels', old_values: { name: 'wx', our_share_rate: 0.3, fee_rate: 0.006 },
    new_values: { name: 'wx', our_share_rate: 0.35, fee_rate: 0.006 },
    changed_fields: { our_share_rate: { old: 0.3, new: 0.35 } }, diffs: [],
  };
  const masked = _internal.maskCpsAuditRow(row, false);
  assert.equal(masked.old_values.our_share_rate, null);
  assert.equal(masked.new_values.our_share_rate, null);
  assert.equal(masked.new_values.fee_rate, null);
  assert.equal(masked.changed_fields.our_share_rate, null);
  assert.equal(masked.old_values.name, 'wx');
  assert.equal(_internal.maskCpsAuditRow(row, true).old_values.our_share_rate, 0.3);
  const users = { table_name: 'users', old_values: { our_share_rate: 1 } };
  assert.equal(_internal.maskCpsAuditRow(users, false).old_values.our_share_rate, 1);
});

test('研究台 intel.source_url 只收 http(s)，javascript: 直接拒绝', () => {
  const { _internal } = require('../src/controllers/cpsResearchController');
  assert.equal(_internal.validateFields('intel', { source_url: 'https://example.com/a?b=1' }), null);
  assert.equal(_internal.validateFields('intel', { source_url: 'http://example.com' }), null);
  assert.equal(_internal.validateFields('intel', { source_url: '' }), null);
  assert.match(_internal.validateFields('intel', { source_url: 'javascript:alert(1)' }), /http\(s\)/);
  assert.match(_internal.validateFields('intel', { source_url: 'data:text/html,x' }), /http\(s\)/);
  assert.match(_internal.validateFields('intel', { source_url: 'https://a b' }), /http\(s\)/);
});

test('只读观察者（countOnly）拿产品字典不带 unit_price，普通账号照常', async () => {
  const { getProducts } = require('../src/controllers/cpsAdminController');
  await CpsProduct.create({ code: 'pr_t1', name: '测试产品 49.9', product_type: 'sub', unit_price: 49.9 });
  const countOnlyReq = { dataScope: { where: {}, countOnly: true }, access: { cpsCountOnly: true } };
  let res = mockRes();
  await getProducts(countOnlyReq, res);
  assert.equal(res.body.code, 0);
  assert.ok(res.body.data.length >= 1);
  for (const p of res.body.data) assert.equal('unit_price' in p, false);

  const adminReq = { dataScope: { where: {} }, access: { role: 'admin' } };
  res = mockRes();
  await getProducts(adminReq, res);
  assert.equal(Number(res.body.data[0].unit_price), 49.9);
});

test('M-1 canReadProject 已导出且 AI 动作不再裸用 findByPk 直出', () => {
  const { canReadProject } = require('../src/controllers/projectController');
  assert.equal(typeof canReadProject, 'function');
  const project = { dept_id: 2, owner_user_id: 9, creator_id: 9, owner_name: '甲' };
  assert.equal(canReadProject(project, { dataScope: { type: 'all' }, user: { roleLevel: 2, id: 1 } }), true);
  assert.equal(canReadProject(project, { dataScope: { type: 'department' }, user: { roleLevel: 1, id: 1, dept_id: 3 } }), false);
  assert.equal(canReadProject(project, { dataScope: { type: 'self' }, user: { roleLevel: 2, id: 1, name: '乙' } }), false);
  assert.equal(canReadProject(project, { dataScope: { type: 'self' }, user: { roleLevel: 2, id: 9, name: '甲' } }), true);
  const src = fs.readFileSync(path.join(__dirname, '../src/ai/controllers/aiController.js'), 'utf8');
  assert.equal(/Project\.findByPk\(projectId\);\s*\n\s*if \(!project\) return error\(res, '项目不存在'\);/.test(src), false);
  assert.ok((src.match(/canReadProject\(project, req\)/g) || []).length >= 2);
});

test('L-5 登录：禁用账号 + 错密码回 401「用户名或密码错误」，不泄露账号状态', async () => {
  const { login } = require('../src/controllers/authController');
  const dept = await Department.create({ name: '测试部', code: 'test_dept' }).catch(() => Department.create({ name: '测试部' }));
  await User.create({ username: 'disabled_u', name: '停用', password_hash: await bcrypt.hash('CorrectPass1!', 4), role: 'dept_staff', dept_id: dept.id, status: 'disabled' });
  const res = mockRes();
  await login({ body: { username: 'disabled_u', password: 'wrong' }, ip: '127.0.0.1', get: () => '' }, res);
  assert.equal(res.statusCode, 401);
  assert.equal(res.body.message, '用户名或密码错误');
  const res2 = mockRes();
  await login({ body: { username: 'disabled_u', password: 'CorrectPass1!' }, ip: '127.0.0.1', get: () => '' }, res2);
  assert.equal(res2.statusCode, 403);
});

test('L-1 已激活且绑到别人的外部身份不许被改绑', async () => {
  const svc = require('../src/services/agentIdentityService');
  const a = await User.create({ username: 'agent_a', name: 'A', password_hash: 'x', role: 'dept_staff', status: 'active' });
  const b = await User.create({ username: 'agent_b', name: 'B', password_hash: 'x', role: 'dept_staff', status: 'active' });
  const c1 = svc.createBindCode(a).code;
  const first = await svc.completeBind({ code: c1, provider: 'popo', externalUserId: 'ext-1' });
  assert.equal(first.identity.user_id, a.id);
  const c2 = svc.createBindCode(b).code;
  await assert.rejects(svc.completeBind({ code: c2, provider: 'popo', externalUserId: 'ext-1' }), /已绑定其他系统账号/);
  const still = await AgentIdentity.findOne({ where: { provider: 'popo', external_user_id: 'ext-1' } });
  assert.equal(still.user_id, a.id);
  // 同一账号重绑（换 token）仍允许
  const c3 = svc.createBindCode(a).code;
  const again = await svc.completeBind({ code: c3, provider: 'popo', externalUserId: 'ext-1' });
  assert.equal(again.identity.user_id, a.id);
});

test('工作日报 POPO 账本：failed 当天可补发一次，unknown（超时）不补，sent 去重', async () => {
  const { deliver, hasFailedDailySummary } = require('../src/services/popoDeliveryService');
  const now = new Date('2026-09-11T02:00:00Z'); // 周五 10:00 CST，外发窗口内
  const policy = { kind: 'daily_summary', target: true };
  const receiver = 'someone@example.com';
  let calls = 0;
  const failing = async () => { calls += 1; const e = new Error('cold'); e.popoCode = 65611; throw e; };
  await assert.rejects(deliver({ receiver, policy, transport: failing, now }));
  assert.equal(calls, 1);
  assert.equal(await hasFailedDailySummary(receiver, now), true);
  const r = await deliver({ receiver, policy, transport: async () => { calls += 1; return { messageId: 'm1' }; }, now });
  assert.equal(calls, 2);
  assert.equal(r.messageId, 'm1');
  assert.equal(await hasFailedDailySummary(receiver, now), false);
  const r3 = await deliver({ receiver, policy, transport: async () => { calls += 1; return {}; }, now });
  assert.equal(r3.skipped, true);
  assert.equal(calls, 2);

  const r2 = 'other@example.com';
  await assert.rejects(deliver({ receiver: r2, policy, transport: async () => { throw new Error('timeout'); }, now }));
  const row = await NotificationDelivery.findOne({ where: { receiver_hash: require('crypto').createHash('sha256').update(r2).digest('hex') } });
  assert.equal(row.status, 'unknown');
  const r4 = await deliver({ receiver: r2, policy, transport: async () => { calls += 1; return {}; }, now });
  assert.equal(r4.skipped, true);
});

test('notify(externalOnly) 不再落站内行', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/services/notificationService.js'), 'utf8');
  assert.match(src, /if \(!event\.externalOnly\) \{/);
  const wr = fs.readFileSync(path.join(__dirname, '../src/services/workReminderService.js'), 'utf8');
  assert.match(wr, /hasFailedDailySummary\(email\)/);
  assert.match(wr, /externalOnly: true, channels: \['popo'\]/);
  assert.match(wr, /'10 12,15 \* \* \*'/);
  assert.match(wr, /skipNonWorkday\('补发轮次'\)/);
});

test('预测启动补偿：18:30 之前只刷快照', () => {
  const { isAfterDailyEvalTime } = require('../src/services/forecastCronService');
  assert.equal(isAfterDailyEvalTime(new Date('2026-09-11T10:00:00+08:00')), false);
  assert.equal(isAfterDailyEvalTime(new Date('2026-09-11T18:29:00+08:00')), false);
  assert.equal(isAfterDailyEvalTime(new Date('2026-09-11T18:30:00+08:00')), true);
  assert.equal(isAfterDailyEvalTime(new Date('2026-09-11T23:59:00+08:00')), true);
  const src = fs.readFileSync(path.join(__dirname, '../src/services/forecastCronService.js'), 'utf8');
  assert.match(src, /if \(!isAfterDailyEvalTime\(\)\) \{\s*\n\s*const batch = await takeDailySnapshots/);
});

test('工作日报 / 登录提醒的项目查询 quarter 必配 year', () => {
  const wr = fs.readFileSync(path.join(__dirname, '../src/services/workReminderService.js'), 'utf8');
  assert.equal(/where: \{ \.\.\.scope, quarter, status/.test(wr), false);
  assert.equal(/quarter: ctx\.quarter, status/.test(wr), false);
});

test('/health 只回 AI 可用性，不回供应商细节；后端只绑回环', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/app.js'), 'utf8');
  assert.equal(/ai_llm: llmProvider\.getStatus\(\),/.test(src), false);
  assert.match(src, /process\.env\.BIND_HOST \|\| '127\.0\.0\.1'/);
  assert.match(src, /httpServer\.close\(/);
});
