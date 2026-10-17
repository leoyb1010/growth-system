const test = require('node:test');
const assert = require('node:assert');
const { Op } = require('sequelize');

const cpsAccess = require('../src/utils/cpsAccess');
const auth = require('../src/middleware/auth');
const pushTarget = require('../src/services/pushTargetService');
const researchAccess = require('../src/controllers/cpsResearchController')._internal;

function responseRecorder() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

async function accessFor(user) {
  const req = { user };
  const res = responseRecorder();
  let nextCount = 0;
  await auth.injectAccessContext(req, res, () => { nextCount += 1; });
  assert.equal(nextCount, 1);
  return req;
}

function applyScope(req, resourceType) {
  const res = responseRecorder();
  let nextCount = 0;
  auth.applyDataScope(resourceType)(req, res, () => { nextCount += 1; });
  return { req, res, nextCount };
}

test('CPS scopeWhere 覆盖客户端渠道/产品条件，而不是并列自写过滤', () => {
  const req = { dataScope: { where: { channel_id: 9, product_id: { [Op.in]: [2, 3] } } } };
  const where = cpsAccess.mergeScopeWhere(req, { channel_id: 1, product_id: 99, status: 'confirmed' });
  assert.equal(where.channel_id, 9);
  assert.deepStrictEqual(where.product_id[Op.in], [2, 3]);
  assert.equal(where.status, 'confirmed');
});

test('CPS 写入 payload 必须同时满足 channel 与 product scope', () => {
  const req = { dataScope: { where: { channel_id: 9, product_id: { [Op.in]: [2, 3] } } } };
  assert.doesNotThrow(() => cpsAccess.assertPayloadInScope(req, { channel_id: 9, product_id: 3 }));
  assert.throws(() => cpsAccess.assertPayloadInScope(req, { channel_id: 8, product_id: 3 }), /其他渠道/);
  assert.throws(() => cpsAccess.assertPayloadInScope(req, { channel_id: 9, product_id: 4 }), /未授权产品/);
});

test('成本字段只对管理员和指定负责人可见', () => {
  assert.equal(cpsAccess.canSeeCpsSensitive({ access: { role: 'super_admin', username: 'admin' } }), true);
  assert.equal(cpsAccess.canSeeCpsSensitive({ access: { role: 'department_member', username: 'liuziting' } }), true);
  assert.equal(cpsAccess.canSeeCpsSensitive({ access: { role: 'department_member', username: 'someone' } }), false);
  assert.equal(cpsAccess.canSeeCpsSensitive({ access: { role: 'super_admin', username: 'admin', cpsDataScopeType: 'cps_channel' } }), false);

  const masked = cpsAccess.maskMetricSensitive({ id: 1, spend_amount: 12, boost_cost: 3, actual_amount: 99 }, false);
  assert.equal(masked.spend_amount, null);
  assert.equal(masked.boost_cost, null);
  assert.equal(masked.actual_amount, 99);
  assert.equal(masked._sensitive_masked, true);
  assert.equal(researchAccess.hasSensitiveInput({ our_share_rate: 0.1 }, 'cps_pay_channels'), true);
  assert.equal(researchAccess.hasSensitiveInput({ name: 'x' }, 'cps_pay_channels'), false);
});

test('CPS 叠加权限不污染全局角色权限，也不放大非 CPS 数据范围', async () => {
  const before = [...auth.ROLE_PERMISSIONS.department_member];
  const req = await accessFor({
    id: 7, username: 'ops-user', name: 'Ops', role: 'dept_staff', roleLevel: 2,
    dept_id: 4, cps_role: 'ops', cps_channel_id: null, cps_product_ids: null,
  });
  assert.deepStrictEqual(auth.ROLE_PERMISSIONS.department_member, before);
  assert.equal(req.access.permissions.includes('cps.write'), true);

  const project = applyScope(req, 'project');
  assert.equal(project.nextCount, 1);
  assert.equal(project.req.dataScope.where.dept_id, 4);

  const cps = applyScope(req, 'cps_metric');
  assert.equal(cps.nextCount, 1);
  // 2026-10 M2：where 带一个可枚举的范围标记 Symbol（sequelize 不认、不进 SQL），这里只比对真正的过滤条件
  assert.deepStrictEqual({ ...cps.req.dataScope.where, [Symbol.for('growth.scopeWhere')]: undefined }, { [Symbol.for('growth.scopeWhere')]: undefined });
  assert.equal(cps.req.dataScope.where[Symbol.for('growth.scopeWhere')], true, 'applyDataScope 的产物要带范围标记');
});

test('损坏的 CPS 产品白名单必须 403，不能失败敞开', async () => {
  const req = await accessFor({
    id: 8, username: 'channel-user', name: 'Channel', role: 'cps_channel_user', roleLevel: 2,
    dept_id: 4, cps_channel_id: 12, cps_product_ids: '{broken', cps_role: null,
  });
  const out = applyScope(req, 'cps_metric');
  assert.equal(out.nextCount, 0);
  assert.equal(out.res.statusCode, 403);
  assert.match(out.res.body.message, /产品范围配置损坏/);
});

test('有效 CPS 产品白名单进入统一 scopeWhere', async () => {
  const req = await accessFor({
    id: 9, username: 'channel-user-2', name: 'Channel', role: 'cps_channel_user', roleLevel: 2,
    dept_id: 4, cps_channel_id: 12, cps_product_ids: '[2,3]', cps_role: null,
  });
  const out = applyScope(req, 'cps_metric');
  assert.equal(out.nextCount, 1);
  assert.equal(out.req.dataScope.where.channel_id, 12);
  assert.deepStrictEqual(out.req.dataScope.where.product_id[Op.in], [2, 3]);
});

test('新哨兵/预测目标只匹配唯一用户名，不按角色广播', () => {
  assert.equal(pushTarget.isTargetUser({ username: pushTarget.TARGET_USERNAME, role: 'admin' }), true);
  assert.equal(pushTarget.isTargetUser({ username: 'another-admin', role: 'admin' }), false);
  assert.equal(pushTarget.isTargetUser({ username: 'member', role: 'dept_staff' }), false);
});
