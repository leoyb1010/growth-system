process.env.DB_DIALECT = 'sqlite'; process.env.DB_STORAGE = ':memory:'; process.env.NODE_ENV = 'test';
process.env.POPO_ADMIN_RECEIVER = 'owner@example.invalid';
// 本文件仅使用注入的 transport，不触发真实网络；显式测试非隔离策略分支。
process.env.AUDIT_MODE = '0';
const test = require('node:test'); const assert = require('node:assert/strict');
const m = require('../src/models');
test.after(() => m.sequelize.close());
test('POPO default deny, explicit summary consent, channel authorization and quiet hours', () => {
  const { canDeliver } = require('../src/services/popoDeliveryService');
  const now = new Date('2026-09-04T01:40:00Z');
  assert.equal(canDeliver('other@example.invalid', { kind: 'daily_summary' }, now), false);
  assert.equal(canDeliver('other@example.invalid', { kind: 'daily_summary', optedIn: true }, now), true);
  assert.equal(canDeliver('other@example.invalid', { kind: 'daily_summary', optedIn: true, external: true }, now), false);
  assert.equal(canDeliver('other@example.invalid', { kind: 'daily_summary', optedIn: true, external: true, channelAuthorized: true }, now), true);
  assert.equal(canDeliver('other@example.invalid', { kind: 'daily_summary', optedIn: true }, new Date('2026-09-04T15:00:00Z')), false);
  assert.equal(canDeliver('other@example.invalid', { kind: 'daily_summary', optedIn: true }, new Date('2026-09-05T01:40:00Z')), false);
  assert.equal(canDeliver('other@example.invalid', { kind: 'critical_system' }, now), false);
  assert.equal(canDeliver('owner@example.invalid', { kind: 'critical_system' }, new Date('2026-09-05T20:00:00Z')), true);
});
test('critical system alerts reach a POPO group sessionId receiver', () => {
  const { canDeliver } = require('../src/services/popoDeliveryService');
  const prev = process.env.POPO_ADMIN_RECEIVER;
  process.env.POPO_ADMIN_RECEIVER = 'GroupSession123456';
  try {
    assert.equal(canDeliver('groupsession123456', { kind: 'critical_system' }, new Date('2026-09-05T20:00:00Z')), true);
    assert.equal(canDeliver('othergroup', { kind: 'critical_system' }, new Date('2026-09-05T20:00:00Z')), false);
  } finally { process.env.POPO_ADMIN_RECEIVER = prev; }
});
test('one daily POPO per receiver survives concurrent requests and reloads, with receipt', async () => {
  const svc = require('../src/services/popoDeliveryService');
  await m.NotificationDelivery.sync({ force: true });
  let sends = 0;
  const args = { receiver: 'other@example.invalid', policy: { kind: 'daily_summary', optedIn: true }, now: new Date('2026-09-04T01:40:00Z'), transport: async () => { sends++; return { messageId: 'synthetic-id' }; } };
  await Promise.all([svc.deliver(args), svc.deliver(args)]);
  delete require.cache[require.resolve('../src/services/popoDeliveryService')];
  await require('../src/services/popoDeliveryService').deliver(args);
  assert.equal(sends, 1);
  const row = await m.NotificationDelivery.findOne();
  assert.equal(row.status, 'sent'); assert.equal(row.message_id, 'synthetic-id');
});
test('notification hub sends only opted-in internal summaries and never individual business alerts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-04T01:40:00Z') });
  const popo = require('../src/services/popoService');
  const users = [{ id: 1, username: 'default', role: 'dept_staff', email: 'default@example.invalid' }, { id: 2, username: 'subscribed', role: 'dept_staff', email: 'opt@example.invalid' }, { id: 3, username: 'channel', role: 'cps_channel_user', email: 'channel@example.invalid' }];
  t.mock.method(m.User, 'findAll', async () => users);
  t.mock.method(m.NotificationPreference, 'findAll', async () => [{ user_id: 2, daily_summary_opt_in: true }, { user_id: 3, daily_summary_opt_in: true }]);
  t.mock.method(m.Notification, 'bulkCreate', async rows => rows);
  t.mock.method(popo, 'isConfigured', () => true);
  const calls = [];
  t.mock.method(popo, 'sendTextSafe', async args => { calls.push(args); return { ok: true }; });
  const notify = require('../src/services/notificationService').notify;
  await notify([1, 2, 3], { type: 'work_reminder', channels: ['popo'], title: 'summary' });
  assert.deepEqual(calls.map(c => c.receiver), ['opt@example.invalid']);
  calls.length = 0;
  await notify([1, 2, 3], { type: 'cps_alert', level: 'critical', channels: ['popo'], title: 'business alert' });
  assert.equal(calls.length, 0);
  t.mock.timers.reset();
});
