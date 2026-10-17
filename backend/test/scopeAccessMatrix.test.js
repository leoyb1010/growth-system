/**
 * M2：action-items / risk-register 越权测试 + 「角色 × 资源 × 动作」权限矩阵。
 *
 * 走真实中间件链：injectAccessContext → requirePermission → applyDataScope → controller。
 * 旧代码的洞：controller 自写范围逻辑 `!scope → {}`（缺范围 = 不过滤），validate* `!scope → null`（缺范围 = 放行）；
 * 无部门的部门/本人范围账号 req.deptFilter = null，被老写法当成「看全部」。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const { sequelize, Department, User, Project, ActionItem, RiskRegister } = require('../src/models');
const auth = require('../src/middleware/auth');
const actionItemController = require('../src/controllers/actionItemController');
const riskRegisterController = require('../src/controllers/riskRegisterController');

const U = {};
const A = {};
const R = {};
let d1; let d2; let p1; let p2;

test.before(async () => {
  await sequelize.sync({ force: true });
  d1 = await Department.create({ name: '矩阵一组' });
  d2 = await Department.create({ name: '矩阵二组' });
  const mk = (username, role, dept, extra = {}) => User.create({ username, name: username, role, dept_id: dept ? dept.id : null, password_hash: 'x'.repeat(20), status: 'active', ...extra });
  U.admin = await mk('mx_admin', 'admin', null);
  U.sup = await mk('mx_sup', 'supervisor', null);
  U.m1 = await mk('mx_m1', 'dept_manager', d1);
  U.s1 = await mk('mx_s1', 'dept_staff', d1);
  U.s1b = await mk('mx_s1b', 'dept_staff', d1);
  U.m2 = await mk('mx_m2', 'dept_manager', d2);
  U.s2 = await mk('mx_s2', 'dept_staff', d2);
  U.ch = await mk('mx_ch', 'cps_channel_user', null, { cps_channel_id: 1 });
  U.nodept = await mk('mx_nodept', 'dept_staff', null);
  p1 = await Project.create({ dept_id: d1.id, type: 'x', name: '一组项目', owner_name: 'mx_s1', owner_user_id: U.s1.id, quarter: 'Q4', year: 2026 });
  p2 = await Project.create({ dept_id: d2.id, type: 'x', name: '二组项目', owner_name: 'mx_s2', owner_user_id: U.s2.id, quarter: 'Q4', year: 2026 });
  const ai = (key, owner, creator) => ActionItem.create({ title: key, owner_id: owner ? owner.id : null, created_by: creator.id }).then((r) => { A[key] = r; });
  await ai('a_s1', U.s1, U.s1);
  await ai('a_s1b', U.s1b, U.s1b);
  await ai('a_s2', U.s2, U.s2);
  await ai('a_m2', null, U.m2);
  const rk = (key, owner, creator, project) => RiskRegister.create({ title: key, owner_id: owner ? owner.id : null, created_by: creator.id, project_id: project ? project.id : null }).then((r) => { R[key] = r; });
  await rk('r_s1', U.s1, U.s1, null);
  await rk('r_p2', null, U.admin, p2);
  await rk('r_s2', U.s2, U.s2, null);
});
test.after(() => sequelize.close());

function reqUser(u) {
  const roleLevel = u.role === 'admin' ? 0 : u.role === 'dept_manager' ? 1 : 2;
  return { id: u.id, username: u.username, name: u.name, role: u.role, roleLevel, dept_id: u.dept_id, cps_channel_id: u.cps_channel_id, cps_role: u.cps_role, aso_role: u.aso_role };
}
function fakeRes() {
  return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}
/** 跑完整中间件链；返回 { status, body } */
async function call(u, perm, resource, handler, { params = {}, body = {}, query = {}, path = '/x' } = {}) {
  const req = { user: reqUser(u), params, body, query, path, headers: {} };
  const res = fakeRes();
  let passed = false;
  await auth.injectAccessContext(req, res, () => { passed = true; });
  if (!passed) return { status: res.statusCode, body: res.body };
  passed = false;
  auth.requirePermission(perm)(req, res, () => { passed = true; });
  if (!passed) return { status: res.statusCode, body: res.body };
  passed = false;
  auth.applyDataScope(resource)(req, res, () => { passed = true; });
  if (!passed) return { status: res.statusCode, body: res.body };
  await handler(req, res);
  return { status: res.statusCode, body: res.body };
}
const titles = (r) => (r.body && r.body.data && r.body.data.data ? r.body.data.data.map((x) => x.title).sort() : null);

test('无部门的本人/部门范围账号：injectAccessContext 直接 403（不再当成看全部）', async () => {
  const r = await call(U.nodept, 'action_item.read', 'action_item', actionItemController.list);
  assert.equal(r.status, 403);
  assert.match(r.body.message, /尚未分配部门/);
  const mgr = await User.create({ username: 'mx_nodept_mgr', name: 'x', role: 'dept_manager', dept_id: null, password_hash: 'x'.repeat(20) });
  assert.equal((await call(mgr, 'action_item.read', 'action_item', actionItemController.list)).status, 403);
  // 全量范围（督导/管理员）与渠道范围账号没有部门是正常的：不拦
  assert.equal((await call(U.sup, 'action_item.read', 'action_item', actionItemController.list)).status, 200);
  assert.equal((await call(U.admin, 'action_item.read', 'action_item', actionItemController.list)).status, 200);
  const req = { user: reqUser(U.ch), path: '/cps/x', headers: {} };
  let passed = false;
  await auth.injectAccessContext(req, fakeRes(), () => { passed = true; });
  assert.equal(passed, true, '渠道账号不受无部门拦截影响');
  // 认证自身的路径放行（看自己是谁 / 改密 / 退出）
  passed = false;
  await auth.injectAccessContext({ user: reqUser(U.nodept), path: '/auth/change-password', headers: {} }, fakeRes(), () => { passed = true; });
  assert.equal(passed, true);
});

test('缺 req.dataScope：action-items / risk-register 读写一律 403（旧代码等于不过滤）', async () => {
  const bare = (u) => ({ user: reqUser(u), params: {}, body: {}, query: {}, headers: {} });
  for (const [handler, extra] of [
    [actionItemController.list, {}],
    [actionItemController.create, { body: { title: '越权新建', owner_id: U.s2.id } }],
    [actionItemController.update, { params: { id: String(A.a_s2.id) }, body: { title: '改' } }],
    [actionItemController.remove, { params: { id: String(A.a_s2.id) } }],
    [riskRegisterController.list, {}],
    [riskRegisterController.create, { body: { title: '越权风险', owner_id: U.s2.id } }],
    [riskRegisterController.update, { params: { id: String(R.r_s2.id) }, body: { title: '改' } }],
  ]) {
    const req = { ...bare(U.s1), ...extra };
    const res = fakeRes();
    await handler(req, res);
    assert.equal(res.statusCode, 403, `${handler.name} 缺范围必须 403（实际 ${res.statusCode}）`);
  }
  await A.a_s2.reload();
  assert.equal(A.a_s2.title, 'a_s2');
  assert.equal(A.a_s2.status, 'pending');
});

test('越权：本人范围只见自己的；部门经理只见本部门；跨部门改/删/指派一律 403', async () => {
  assert.deepEqual(titles(await call(U.s1, 'action_item.read', 'action_item', actionItemController.list)), ['a_s1']);
  assert.deepEqual(titles(await call(U.m1, 'action_item.read', 'action_item', actionItemController.list)), ['a_s1', 'a_s1b']);
  assert.deepEqual(titles(await call(U.m2, 'action_item.read', 'action_item', actionItemController.list)), ['a_m2', 'a_s2']);
  assert.deepEqual(titles(await call(U.admin, 'action_item.read', 'action_item', actionItemController.list)), ['a_m2', 'a_s1', 'a_s1b', 'a_s2']);

  assert.equal((await call(U.m1, 'action_item.update', 'action_item', actionItemController.update, { params: { id: String(A.a_s2.id) }, body: { title: 'x' } })).status, 403);
  assert.equal((await call(U.m1, 'action_item.delete', 'action_item', actionItemController.remove, { params: { id: String(A.a_s2.id) } })).status, 403);
  assert.equal((await call(U.s1, 'action_item.update', 'action_item', actionItemController.update, { params: { id: String(A.a_s1b.id) }, body: { title: 'x' } })).status, 403, '同部门他人的也不行');
  assert.equal((await call(U.m1, 'action_item.create', 'action_item', actionItemController.create, { body: { title: '指派到二组', owner_id: U.s2.id } })).status, 403);
  assert.equal((await call(U.s1, 'action_item.create', 'action_item', actionItemController.create, { body: { title: '指派给同事', owner_id: U.s1b.id } })).status, 403);
  const ok = await call(U.m1, 'action_item.update', 'action_item', actionItemController.update, { params: { id: String(A.a_s1b.id) }, body: { priority: 'high' } });
  assert.equal(ok.status, 200, '本部门的可以改');

  // 风险台账：部门范围 = 本部门人建/负责的 + 挂在本部门项目下的
  assert.deepEqual(titles(await call(U.s1, 'risk_register.read', 'risk_register', riskRegisterController.list)), ['r_s1']);
  assert.deepEqual(titles(await call(U.m2, 'risk_register.read', 'risk_register', riskRegisterController.list)), ['r_p2', 'r_s2']);
  assert.deepEqual(titles(await call(U.m1, 'risk_register.read', 'risk_register', riskRegisterController.list)), ['r_s1']);
  assert.equal((await call(U.m1, 'risk_register.update', 'risk_register', riskRegisterController.update, { params: { id: String(R.r_p2.id) }, body: { title: 'x' } })).status, 403);
  assert.equal((await call(U.m1, 'risk_register.create', 'risk_register', riskRegisterController.create, { body: { title: '关联二组项目', project_id: p2.id } })).status, 403);
  assert.equal((await call(U.m1, 'risk_register.create', 'risk_register', riskRegisterController.create, { body: { title: '关联一组项目', project_id: p1.id } })).status, 200);
  await R.r_p2.reload();
  assert.equal(R.r_p2.title, 'r_p2');
});

/**
 * 权限矩阵：200 = 放行，403 = 拒绝。改权限表（ROLE_PERMISSIONS）或范围逻辑时这里必须同步改，
 * 逼 review 时把「谁能对什么做什么」摊开看。数据都是对方部门的那一条，越权会体现为 200。
 */
const MATRIX = [
  //  role     action_item: read create update delete   risk_register: read create update
  ['admin', { ai: [200, 200, 200, 200], rr: [200, 200, 200] }],
  ['sup', { ai: [200, 403, 403, 403], rr: [200, 403, 403] }],
  ['m1', { ai: [200, 200, 403, 403], rr: [200, 200, 403] }],
  ['s1', { ai: [200, 200, 403, 403], rr: [200, 403, 403] }],
  ['ch', { ai: [403, 403, 403, 403], rr: [403, 403, 403] }],
];

test('权限矩阵：角色 × 资源 × 动作（目标都是二组的数据）', async () => {
  for (const [who, exp] of MATRIX) {
    const u = U[who];
    const got = {
      ai: [
        (await call(u, 'action_item.read', 'action_item', actionItemController.list)).status,
        (await call(u, 'action_item.create', 'action_item', actionItemController.create, { body: { title: `${who} 新建`, owner_id: who === 'admin' ? U.s2.id : undefined } })).status,
        (await call(u, 'action_item.update', 'action_item', actionItemController.update, { params: { id: String(A.a_s2.id) }, body: { priority: 'low' } })).status,
        (await call(u, 'action_item.delete', 'action_item', actionItemController.remove, { params: { id: String(A.a_m2.id) } })).status,
      ],
      rr: [
        (await call(u, 'risk_register.read', 'risk_register', riskRegisterController.list)).status,
        (await call(u, 'risk_register.create', 'risk_register', riskRegisterController.create, { body: { title: `${who} 风险` } })).status,
        (await call(u, 'risk_register.update', 'risk_register', riskRegisterController.update, { params: { id: String(R.r_s2.id) }, body: { probability: 'low' } })).status,
      ],
    };
    assert.deepEqual(got, exp, `${who} 的权限矩阵不符`);
    // admin 的删除把 a_m2 取消了：恢复，后续角色仍以它为目标
    await A.a_m2.update({ status: 'pending' });
  }
});

test('AI 生成行动项/风险：缺范围拒绝；本人范围不能指派他人、不能关联别组项目', async () => {
  const ai = require('../src/ai/controllers/aiController');
  const bare = { user: reqUser(U.s1), params: {}, query: {}, headers: {}, body: { actions: [{ title: '缺范围生成', owner_id: U.s2.id }] } };
  const res = fakeRes();
  await ai.materializeActions(bare, res);
  assert.equal(res.statusCode, 403, '缺 req.dataScope 必须拒绝（旧代码放行）');
  assert.equal(await ActionItem.count({ where: { title: '缺范围生成' } }), 0);

  const viaChain = (u, body, handler) => call(u, 'ai.use', 'project', handler, { body });
  assert.equal((await viaChain(U.s1, { actions: [{ title: '指派他人', owner_id: U.s2.id }] }, ai.materializeActions)).status, 403);
  assert.equal((await viaChain(U.m1, { risks: [{ title: '关联二组', project_id: p2.id }] }, ai.materializeRisks)).status, 403);
  assert.equal((await viaChain(U.s1, { risks: [{ title: '关联自己的项目', project_id: p1.id }] }, ai.materializeRisks)).status, 200);
});
