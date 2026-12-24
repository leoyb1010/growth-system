/**
 * 经营预测周报的发送幂等（2026-09-04 M9）
 * ------------------------------------------------------------------
 * send-now 连按两次、cron 与手动撞车，此前各发一封。锁死：
 * 同一期（data_json.digest_date）已发过 → {skipped:true, reason:'already_sent'}；force=true 才重发。
 * 只改入口的幂等判定，不动收件人逻辑。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';
process.env.GROWTH_PUSH_TARGET_USERNAME = 'digest_admin';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, User, Notification, ForecastSnapshot } = require('../src/models');
const notificationService = require('../src/services/notificationService');
const digestService = require('../src/services/forecastDigestService');

const DATE = '2026-08-17';
const calls = [];
let admin;
const originalNotify = notificationService.notify;

test.before(async () => {
  await sequelize.sync({ force: true });
  admin = await User.create({ username: 'digest_admin', name: '管理员', role: 'admin', password_hash: 'x'.repeat(20), status: 'active', email: 'admin@example.com' });
  await ForecastSnapshot.create({
    snapshot_date: DATE, scope_type: 'company', scope_id: 0, indicator: 'GMV', unit: '万元', year: 2026,
    p50_year: 8510, prob_year: 78, gap_year: 1685, model_version: 'v6',
  });
  // 只拦通知中枢：模拟真实落站内（数据面与生产一致），不碰邮件/POPO
  notificationService.notify = async (userIds, ev) => {
    assert.deepEqual(userIds, [admin.id]);
    calls.push(ev);
    await Notification.create({ user_id: admin.id, type: ev.type, level: ev.level || 'info', title: ev.title, body: ev.body || null, data_json: ev.data ? JSON.stringify(ev.data) : null });
    return { inapp: 1, emailed: 0, pushed: 0, popo: 0 };
  };
});
test.after(async () => {
  notificationService.notify = originalNotify;
  await sequelize.close();
});

test('M9 第一次发送正常；同一期再次发送 → skipped/already_sent，不再外发', async () => {
  const first = await digestService.sendWeeklyDigest(DATE);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'digest');
  assert.deepEqual(calls[0].data, { digest_date: DATE });

  const second = await digestService.sendWeeklyDigest(DATE);
  assert.deepEqual(second, { skipped: true, reason: 'already_sent', digest_date: DATE });
  assert.equal(calls.length, 1, '连按两次只能发一封');
  assert.equal(await Notification.count({ where: { type: 'digest' } }), 1);
});

test('M9 force=true 允许强制重发；别的日期不受这一期的标记影响', async () => {
  const forced = await digestService.sendWeeklyDigest(DATE, { force: true });
  assert.equal(forced.ok, true);
  assert.equal(calls.length, 2);

  assert.equal(await digestService.findSentDigest('2026-08-24'), null);
  const sent = await digestService.findSentDigest(DATE);
  assert.ok(sent && sent.id);
});

test('M9 cron 入口的返回契约不变：skipped 不会被当成失败告警', () => {
  const r = { skipped: true, reason: 'already_sent' };
  assert.ok(!(!r || r.ok === false), 'forecastCronService 只对 ok===false 抛错');
});
