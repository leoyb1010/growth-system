/**
 * 每日工作日报的并发互斥（2026-09-04 M10）
 * ------------------------------------------------------------------
 * 「今日已发」是查后写、notifications 没有 (user_id, type, day) 唯一键：
 * cron 与「立即推送」撞车（或 push-now 连点两次）→ 全员各收两遍。
 * 锁死：Promise.all 并发两次 → 只发一轮；轮后再调 → 全部按当日已推跳过。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';
process.env.AUDIT_MODE = '1';   // 外发三通道一律不走（这里已经拦掉了通知中枢，双保险）

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, Department, User, Notification } = require('../src/models');
const notificationService = require('../src/services/notificationService');
const { pushDailyWorkReminders } = require('../src/services/workReminderService');

const calls = [];
const originalNotify = notificationService.notify;

test.before(async () => {
  await sequelize.sync({ force: true });
  const dept = await Department.create({ name: '拓展组-日报互斥' });
  await User.create({ username: 'wr_a', name: '甲', role: 'dept_staff', dept_id: dept.id, password_hash: 'x'.repeat(20), status: 'active', email: 'a@example.com' });
  await User.create({ username: 'wr_b', name: '乙', role: 'dept_staff', dept_id: dept.id, password_hash: 'x'.repeat(20), status: 'active', email: 'b@example.com' });
  await User.create({ username: 'wr_sup', name: '督导', role: 'supervisor', dept_id: dept.id, password_hash: 'x'.repeat(20), status: 'active' });
  // 2026-10 起无信号日报只发给订阅了每日摘要的人；这里锁的是并发互斥，两人都订阅
  const { NotificationPreference } = require('../src/models');
  for (const u of await User.findAll({ where: { username: ['wr_a', 'wr_b'] } })) {
    await NotificationPreference.create({ user_id: u.id, daily_summary_opt_in: true });
  }
  notificationService.notify = async (userIds, ev) => {
    calls.push({ userIds, type: ev.type });
    for (const id of userIds) {
      await Notification.create({ user_id: id, type: ev.type, level: ev.level || 'info', title: ev.title, body: ev.body || null });
    }
    return { inapp: userIds.length, emailed: 0, pushed: 0, popo: 0 };
  };
});
test.after(async () => {
  notificationService.notify = originalNotify;
  await sequelize.close();
});

test('M10 并发两次只跑一轮：每人只收一条，第二个调用方复用同一份结果', async () => {
  const [a, b] = await Promise.all([pushDailyWorkReminders(), pushDailyWorkReminders()]);
  assert.deepEqual(a, b);
  assert.equal(a.pushed, 2, '两个在职员工各一条（督导不发）');
  assert.equal(calls.length, 2, '通知中枢只被调 2 次，不是 4 次');
  assert.equal(await Notification.count({ where: { type: 'work_reminder' } }), 2);
});

test('M10 一轮结束后再调：全员按「当日已推」跳过，不重复外发', async () => {
  const again = await pushDailyWorkReminders();
  assert.equal(again.pushed, 0);
  assert.equal(again.skipped, 2);
  assert.equal(calls.length, 2);
  assert.equal(await Notification.count({ where: { type: 'work_reminder' } }), 2);
});
