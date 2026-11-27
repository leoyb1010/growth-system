/**
 * R2-3 通知按类批量已读合约测试（内存 SQLite，零写生产库）
 * 验证：
 *  1. 按 type 批量已读仅影响本人该类型，不波及其他类型与其他用户；
 *  2. 非法 type 返回 400 且零写入；
 *  3. 自动排除已归档（archived_at 非空）与未到期稍后（snoozed_until > now），包含已到期稍后；
 *  4. 无参调用向后兼容，返回 { marked, type: null }；
 *  5. NOTIFICATION_TYPES 注册表中每一项均可被正常接受。
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, User, Notification } = require('../src/models');
const { NOTIFICATION_TYPES } = require('../src/services/notificationService');
const ctrl = require('../src/controllers/notificationController');

let userA;
let userB;

const makeRes = () => ({
  statusCode: 200,
  status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; },
});
const call = async (fn, user, { body = {}, query = {}, params = {} } = {}) => {
  const r = makeRes();
  await fn({ user: { id: user.id, role: user.role }, body, query, params }, r);
  return r;
};

test.before(async () => {
  await sequelize.sync({ force: true });
  const pw = 'x'.repeat(20);
  userA = await User.create({ username: 'nb_a', name: '用户A', role: 'dept_staff', status: 'active', password_hash: pw });
  userB = await User.create({ username: 'nb_b', name: '用户B', role: 'dept_staff', status: 'active', password_hash: pw });
});

test.after(async () => {
  await sequelize.close();
});

test.beforeEach(async () => {
  await Notification.destroy({ where: {} });
});

test('按类批量已读：仅标记本人匹配类型且返回精确 marked，跨用户与其他类型零影响', async () => {
  const rows = await Notification.bulkCreate([
    { user_id: userA.id, type: 'work_reminder', level: 'info', title: 'A日报1' },
    { user_id: userA.id, type: 'work_reminder', level: 'info', title: 'A日报2' },
    { user_id: userA.id, type: 'cps_alert', level: 'warning', title: 'A预警' },
    { user_id: userB.id, type: 'work_reminder', level: 'info', title: 'B日报' },
  ]);

  const r = await call(ctrl.markAllRead, userA, { body: { type: 'work_reminder' } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.code, 0);
  assert.equal(r.body.data.marked, 2);
  assert.equal(r.body.data.type, 'work_reminder');

  const after = await Notification.findAll({ order: [['id', 'ASC']], raw: true });
  const byId = new Map(after.map((x) => [x.id, x]));
  assert.ok(byId.get(rows[0].id).read_at, 'A work_reminder #1 should be read');
  assert.ok(byId.get(rows[1].id).read_at, 'A work_reminder #2 should be read');
  assert.equal(byId.get(rows[2].id).read_at, null, 'A cps_alert must stay unread');
  assert.equal(byId.get(rows[3].id).read_at, null, 'B work_reminder must stay unread');
});

test('非法 type 返回 400 且不修改任何记录', async () => {
  const row = await Notification.create({ user_id: userA.id, type: 'work_reminder', level: 'info', title: 'A日报' });
  for (const bad of ['nonexistent', 'work_reminder OR 1=1', 123, ['work_reminder'], { type: 'system' }]) {
    const r = await call(ctrl.markAllRead, userA, { body: { type: bad } });
    assert.equal(r.statusCode, 400, `Expected 400 for ${JSON.stringify(bad)}`);
    assert.notEqual(r.body.code, 0);
  }
  const fresh = await Notification.findByPk(row.id, { raw: true });
  assert.equal(fresh.read_at, null);
});

test('排除已归档与未到期稍后通知，保留已到期稍后通知参与批量已读', async () => {
  const now = Date.now();
  const active = await Notification.create({ user_id: userA.id, type: 'forecast_alert', level: 'warning', title: '正常未读' });
  const expiredSnooze = await Notification.create({
    user_id: userA.id, type: 'forecast_alert', level: 'warning', title: '已到期稍后',
    snoozed_until: new Date(now - 60_000),
  });
  const futureSnooze = await Notification.create({
    user_id: userA.id, type: 'forecast_alert', level: 'warning', title: '未到期稍后',
    snoozed_until: new Date(now + 3600_000),
  });
  const archived = await Notification.create({
    user_id: userA.id, type: 'forecast_alert', level: 'warning', title: '已归档未读',
    archived_at: new Date(now - 3600_000),
  });

  const r = await call(ctrl.markAllRead, userA, { body: { type: 'forecast_alert' } });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.data.marked, 2);

  const check = async (id) => (await Notification.findByPk(id, { raw: true })).read_at;
  assert.ok(await check(active.id), 'active row marked read');
  assert.ok(await check(expiredSnooze.id), 'expired snooze marked read');
  assert.equal(await check(futureSnooze.id), null, 'future snooze must stay unread');
  assert.equal(await check(archived.id), null, 'archived row must stay untouched');
});

test('无参调用向后兼容：标记本人全部活跃未读，排除归档/未到期稍后与他人的通知', async () => {
  const now = Date.now();
  await Notification.bulkCreate([
    { user_id: userA.id, type: 'work_reminder', level: 'info', title: 'A1' },
    { user_id: userA.id, type: 'cps_alert', level: 'critical', title: 'A2' },
    { user_id: userA.id, type: 'digest', level: 'info', title: 'A归档', archived_at: new Date(now - 1000) },
    { user_id: userA.id, type: 'system', level: 'info', title: 'A稍后', snoozed_until: new Date(now + 600_000) },
    { user_id: userB.id, type: 'cps_alert', level: 'critical', title: 'B1' },
  ]);

  const r = await call(ctrl.markAllRead, userA, { body: {} });
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.data.marked, 2);
  assert.equal(r.body.data.type, null);

  const bUnread = await Notification.count({ where: { user_id: userB.id, read_at: null } });
  assert.equal(bUnread, 1);
  const aUnread = await Notification.count({ where: { user_id: userA.id, read_at: null } });
  assert.equal(aUnread, 2, 'archived and future-snoozed rows remain unread');
});

test('注册表单源性：NOTIFICATION_TYPES 中所有类型均被 markAllRead 接受', async () => {
  assert.ok(Array.isArray(NOTIFICATION_TYPES) && NOTIFICATION_TYPES.length >= 5);
  for (const t of NOTIFICATION_TYPES) {
    const r = await call(ctrl.markAllRead, userA, { body: { type: t } });
    assert.equal(r.statusCode, 200, `type ${t} should be accepted`);
    assert.equal(r.body.data.type, t);
  }
});
