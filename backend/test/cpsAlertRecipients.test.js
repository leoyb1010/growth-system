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

test('S-2 内部收件人：CPS 内部经营角色 + 公司级负责人；叠加 channel_user 的账号按渠道口径', async () => {
  const { User, sequelize } = require('../src/models');
  const pushTarget = require('../src/services/pushTargetService');
  const orig = pushTarget.resolveTargetUserId;
  pushTarget.resolveTargetUserId = async () => 1;
  try {
    await sequelize.sync({ force: true });
    const { Department } = require('../src/models');
    const dept = await Department.create({ id: 2, name: '收件人测试部门' });
    const mk = (attrs) => User.create({ password_hash: 'x'.repeat(20), status: 'active', ...attrs });
    await mk({ id: 1, username: 'owner', name: '公司负责人', role: 'admin' });
    await mk({ id: 2, username: 'ops_main', name: '主角色运营', role: 'cps_ops' });
    await mk({ id: 3, username: 'ops_overlay', name: '叠加运营', role: 'dept_staff', dept_id: dept.id, cps_role: 'admin' });
    await mk({ id: 4, username: 'dup_admin', name: '重复管理员', role: 'admin' });
    await mk({ id: 5, username: 'overlay_channel', name: '叠加渠道', role: 'cps_ops', cps_role: 'channel_user', cps_channel_id: 3 });
    await mk({ id: 6, username: 'ch_user', name: '渠道商', role: 'cps_channel_user', cps_channel_id: 3 });
    await mk({ id: 7, username: 'ch_viewer', name: '观察者', role: 'cps_channel_viewer', cps_channel_id: 3 });
    await mk({ id: 8, username: 'ch_white', name: '白名单渠道', role: 'cps_channel_user', cps_channel_id: 3, cps_product_ids: '[12]' });
    await mk({ id: 9, username: 'ch_broken', name: '白名单损坏', role: 'cps_channel_user', cps_channel_id: 3, cps_product_ids: '[true]' });

    const evt = { ...EVENT, channel_id: 3, product_id: 12 };
    const { internalIds, channelIds } = await __private.resolveAlertRecipients(evt);
    assert.deepEqual(internalIds.sort(), [1, 2, 3], '内部组：公司负责人 + 主角色运营 + 叠加运营；重复 admin 不收');
    assert.deepEqual(channelIds.sort(), [5, 6, 8], '渠道组：叠加 channel_user 的内部账号 + 本渠道账号 + 白名单含本产品的账号');
    assert.ok(!channelIds.includes(7), '只读观察者不收运营预警');
    assert.ok(!internalIds.includes(5) && channelIds.includes(5), '叠加 channel_user 的内部账号按渠道口径收，不进内部组');
    assert.ok(!channelIds.includes(9), '白名单损坏的渠道账号不收');

    const other = await __private.resolveAlertRecipients({ ...evt, product_id: 13 });
    assert.ok(!other.channelIds.includes(8), '白名单不含该产品的渠道账号不收');
  } finally { pushTarget.resolveTargetUserId = orig; await sequelize.close(); }
});

test('S-2 渠道侧收件人排除只读观察者：与权限上下文的 cpsCountOnly 同一口径', () => {
  assert.deepEqual(__private.CHANNEL_EXCLUDED_ROLES, ['cps_channel_viewer']);
  const a = auth.buildAccess({ id: 1, role: 'cps_channel_viewer', cps_channel_id: 3 });
  assert.equal(a.cpsCountOnly, true);
  assert.equal(a.cpsDataScopeType, 'cps_channel');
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
