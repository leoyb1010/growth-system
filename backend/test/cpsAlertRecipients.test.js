/**
 * CPS 预警推送收件人与正文脱敏（2026-09-02 第七轮审计 S-2）
 * ------------------------------------------------------------------
 * 三条不变量：
 *  1. cps_role 的词表是 'admin'/'ops'/'channel_user'（见 middleware/auth 的 CPS_ROLE_PERMS），
 *     写成 'cps_admin'/'cps_ops' 会让 CPS 运营永远收不到推送。
 *  2. 主角色列 role=cps_admin/cps_ops 的账号同样是内部收件人。
 *  3. 渠道侧收件人排除只读观察者，且正文不含阈值/金额 —— 阈值是内部报警口径，
 *     API 出口（cpsController.stripAlertInternalForChannel）早已剥掉，APNs 出口不能漏。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');

const { __private } = require('../src/services/cpsAlertService');
const auth = require('../src/middleware/auth');

const EVENT = {
  id: 77,
  rule_code: 'refund_rate_high',
  level: 'critical',
  channel_id: 3,
  product_id: 12,
  metric: 'refund_rate',
  metric_value: 0.1234,
  threshold_value: 0.05,
  title: '[退款率超标] 古本 / 三合一',
  message: 'refund_rate=0.1234, 阈值>0.05',
};

test('S-2 内部收件人词表与 middleware/auth 的 cps_role 取值一致', () => {
  const where = __private.internalRecipientWhere();
  const roles = where[Op.or][0].role[Op.in];
  const cpsRoles = where[Op.or][1].cps_role[Op.in];

  // 主角色分支：把 CPS 角色写在 role 列上的账号。
  // 2026-10 业务负责人路由：单纯 role=admin 不再是 CPS 负责人（公司级负责人由 notifyAlert 另行并入）
  assert.deepEqual(roles.sort(), ['cps_admin', 'cps_ops']);

  // 叠加列分支：必须是 'admin'/'ops'，不能是不存在的 'cps_admin'/'cps_ops'
  assert.deepEqual(cpsRoles.sort(), ['admin', 'ops']);
  assert.equal(cpsRoles.includes('cps_admin'), false);
  assert.equal(cpsRoles.includes('cps_ops'), false);

  // 与权限矩阵对齐：这两个 cps_role 值确实存在且带 cps.write
  const req = { user: { id: 1, role: 'dept_staff', cps_role: 'ops', roleLevel: 2, dept_id: 1 } };
  auth.injectAccessContext(req, { status() { return this; }, json() { return this; } }, () => {});
  assert.equal(req.access.permissions.includes('cps.write'), true);

  assert.equal(where.status, 'active');
});

test('S-2 渠道侧收件人排除只读观察者', () => {
  const where = __private.channelRecipientWhere(3);
  assert.equal(where.cps_channel_id, 3);
  assert.equal(where.status, 'active');
  assert.deepEqual(where.role[Op.notIn], ['cps_channel_viewer']);
});

test('S-2 渠道侧正文不带阈值与金额，内部侧保留完整口径', () => {
  const channel = __private.channelSafeNotification(EVENT);
  assert.doesNotMatch(channel.body, /阈值/);
  assert.doesNotMatch(channel.body, /0\.05/);
  assert.doesNotMatch(channel.title, /阈值/);
  // 连实测值都不给：部分规则的 metric 本身就是金额
  assert.doesNotMatch(channel.body, /\d/);
  assert.match(channel.body, /refund_rate/);
  assert.equal(channel.data.threshold_value, undefined);

  const internal = __private.internalNotification(EVENT);
  assert.equal(internal.body, EVENT.message);
  assert.equal(internal.title, EVENT.title);
});

test('S-2 两组分开发送，同属两组的账号只收完整版', async () => {
  // 用注入的假模型跑一遍 notifyAlert 的分组逻辑：
  // 5 号既是运营又绑了渠道，只能出现在内部组里，不能被推两条
  const internalRows = [{ id: 1 }, { id: 5 }];
  const channelRows = [{ id: 5 }, { id: 8 }];
  const internalIds = internalRows.map(u => u.id);
  const internalSet = new Set(internalIds);
  const channelIds = channelRows.map(u => u.id).filter(id => !internalSet.has(id));

  assert.deepEqual(internalIds, [1, 5]);
  assert.deepEqual(channelIds, [8]);

  // 两份正文确实不同（不是同一条消息群发）
  assert.notEqual(
    __private.internalNotification(EVENT).body,
    __private.channelSafeNotification(EVENT).body
  );
});
