/**
 * 2026-10 通知改造（PLAN §5.1）—— 数据库行为测试（内存 SQLite，外发全部 mock）
 *  · reason 推断：项目负责人 / 协作人 / 部门负责人、阈值、汇总、工作日报、显式值优先
 *  · digest 合并窗口：同人同键 30 分钟内合并成一条；过窗新建；critical 不合并；窗口内外发只发首条
 *  · critical 绕过静音与偏好
 *  · 节流跨实例：重新加载 service（= 进程重启）后仍被节流
 *  · 收件箱：snooze / archive / unarchive 只能操作本人；列表与未读数过滤；稍后到期回到顶部
 *  · 成效：连续 4 周已读率 <15% 进建议名单，断档周不算连续
 *  · 迁移 026：旧表结构上重复执行幂等
 */
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.GROWTH_PUSH_TARGET_USERNAME = 'ni_target';
delete process.env.FEISHU_WEBHOOK_URL;
delete process.env.NOTIFY_DIGEST_WINDOW_MIN;

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Sequelize } = require('sequelize');

const models = require('../src/models');
const { sequelize, Department, User, Project, Notification, NotificationMute, NotificationPreference, NotificationDelivery } = models;
const notificationService = require('../src/services/notificationService');
const ctrl = require('../src/controllers/notificationController');
const popoService = require('../src/services/popoService');

let dept; let target; let mgr; let staff; let collab; let other; let project;

const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const call = async (fn, user, { params = {}, query = {}, body = {} } = {}) => {
  const r = res();
  await fn({ user: { id: user.id, role: user.role }, params, query, body }, r);
  return r;
};
const auditOn = () => { process.env.AUDIT_MODE = '1'; };

test.before(async () => {
  await sequelize.sync({ force: true });
  dept = await Department.create({ name: '拓展组-NI' });
  const pw = 'x'.repeat(20);
  target = await User.create({ username: 'ni_target', name: '袁博', role: 'admin', status: 'active', password_hash: pw, email: 'target@example.invalid' });
  mgr = await User.create({ username: 'ni_mgr', name: '经理', role: 'dept_manager', dept_id: dept.id, status: 'active', password_hash: pw });
  staff = await User.create({ username: 'ni_staff', name: '成员', role: 'dept_staff', dept_id: dept.id, status: 'active', password_hash: pw });
  collab = await User.create({ username: 'ni_collab', name: '协作', role: 'dept_staff', dept_id: dept.id, status: 'active', password_hash: pw });
  other = await User.create({ username: 'ni_other', name: '旁人', role: 'dept_staff', status: 'active', password_hash: pw });
  project = await Project.create({
    dept_id: dept.id, type: '渠道合作', name: '通知样本项目', owner_name: '成员', owner_user_id: staff.id,
    member_user_ids: JSON.stringify([collab.id]), goal: 'g', status: '正常', quarter: 'Q4', year: 2026, creator_id: staff.id,
  });
});
test.after(async () => { await sequelize.close(); });

// ---------------------------------------------------------------- reason

test('reason：项目提醒按收件人与项目的关系推断（负责人 / 协作人 / 部门负责人）', async () => {
  auditOn();
  await notificationService.notify([staff.id, collab.id, mgr.id], {
    type: 'system_project', level: 'info', title: '项目到期', data: { project_id: project.id },
  });
  const rows = await Notification.findAll({ where: { title: '项目到期' }, raw: true });
  const by = Object.fromEntries(rows.map((r) => [r.user_id, r.reason]));
  assert.equal(by[staff.id], 'owner');
  assert.equal(by[collab.id], 'collaborator');
  assert.equal(by[mgr.id], 'manager');
});

test('reason：按类型推断（阈值 / 汇总 / 系统 / 工作日报），显式值与按人映射优先', async () => {
  auditOn();
  const { inferReason, reasonContext } = notificationService._internal;
  const ctx = reasonContext();
  const r = (u, extra = {}) => ({ user_id: u.id, role: u.role, dept_id: u.dept_id, target: u.username === 'ni_target', ...extra });
  assert.equal(await inferReason({ type: 'forecast_alert' }, r(target), ctx), 'threshold');
  assert.equal(await inferReason({ type: 'cps_alert' }, r(target), ctx), 'threshold');
  assert.equal(await inferReason({ type: 'digest' }, r(target), ctx), 'digest');
  assert.equal(await inferReason({ type: 'system' }, r(target), ctx), 'system');
  assert.equal(await inferReason({ type: 'work_reminder' }, r(target), ctx), 'owner');
  assert.equal(await inferReason({ type: 'work_reminder' }, r(mgr), ctx), 'manager');
  assert.equal(await inferReason({ type: 'work_reminder' }, r(staff), ctx), 'owner');
  assert.equal(await inferReason({ type: 'forecast_alert', data: { due_date: '2026-10-20' } }, r(staff), ctx), 'deadline');
  assert.equal(await inferReason({ type: 'cps_alert', data: { mentioned_user_ids: [staff.id] } }, r(staff), ctx), 'mention');

  await notificationService.notify([staff.id, mgr.id], { type: 'forecast_alert', level: 'warning', title: '显式 reason', reason: 'deadline' });
  await notificationService.notify([staff.id, mgr.id], { type: 'forecast_alert', level: 'warning', title: '按人 reason', reason: { [mgr.id]: 'manager', [staff.id]: 'bogus' } });
  const a = await Notification.findAll({ where: { title: '显式 reason' }, raw: true });
  assert.deepEqual(a.map((x) => x.reason), ['deadline', 'deadline']);
  const b = Object.fromEntries((await Notification.findAll({ where: { title: '按人 reason' }, raw: true })).map((x) => [x.user_id, x.reason]));
  assert.equal(b[mgr.id], 'manager');
  assert.equal(b[staff.id], 'threshold', '非法值回退推断');
});

// ---------------------------------------------------------------- digest

test('digest：同人同键窗口内合并成一条（digest_count 累加、重置未读、保留最新链接），过窗新建、按人隔离', async () => {
  auditOn();
  const ev = (n) => ({ type: 'cps_alert', level: 'warning', title: `渠道预警 ${n}`, body: `正文 ${n}`, link: `/cps?n=${n}`, digestKey: 'cps_alert:7', muteKey: `cps_alert:R${n}:7:all` });
  await notificationService.notify([staff.id], ev(1));
  const first = await Notification.findOne({ where: { user_id: staff.id, digest_key: 'cps_alert:7' } });
  await first.update({ read_at: new Date() });
  const r2 = await notificationService.notify([staff.id, other.id], ev(2));
  assert.equal(r2.merged, 1, 'staff 的第二条合并；other 是新收件人单独建行');
  let rows = await Notification.findAll({ where: { user_id: staff.id, digest_key: 'cps_alert:7' } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].digest_count, 2);
  assert.equal(rows[0].read_at, null, '合并后重新置为未读');
  assert.equal(rows[0].title, '渠道预警 2');
  assert.equal(rows[0].link, '/cps?n=2');
  const data = JSON.parse(rows[0].data_json);
  assert.deepEqual(data.mute_keys.sort(), ['cps_alert:R1:7:all', 'cps_alert:R2:7:all']);
  assert.equal(data.digest_items.length, 2);
  assert.equal(await Notification.count({ where: { user_id: other.id, digest_key: 'cps_alert:7' } }), 1);

  // 过窗：把窗口起点挪到 31 分钟前，下一条应新建
  await sequelize.query('UPDATE notifications SET created_at = :t WHERE id = :id', { replacements: { t: new Date(Date.now() - 31 * 60000).toISOString().replace('T', ' ').replace('Z', ' +00:00'), id: rows[0].id } });
  await notificationService.notify([staff.id], ev(3));
  rows = await Notification.findAll({ where: { user_id: staff.id, digest_key: 'cps_alert:7' }, order: [['id', 'ASC']] });
  assert.equal(rows.length, 2);
  assert.equal(rows[1].digest_count, 1);
});

test('digest：窗口长度可由 NOTIFY_DIGEST_WINDOW_MIN 配置；已归档 / 稍后中的行不再被合并', async () => {
  auditOn();
  process.env.NOTIFY_DIGEST_WINDOW_MIN = '5';
  try {
    assert.equal(notificationService._internal.digestWindowMs(), 5 * 60000);
  } finally { delete process.env.NOTIFY_DIGEST_WINDOW_MIN; }
  assert.equal(notificationService._internal.digestWindowMs(), 30 * 60000);
  const ev = { type: 'forecast_alert', level: 'warning', title: '归档后', digestKey: 'forecast_alert:dept:9' };
  await notificationService.notify([mgr.id], ev);
  const row = await Notification.findOne({ where: { user_id: mgr.id, digest_key: 'forecast_alert:dept:9' } });
  await row.update({ archived_at: new Date() });
  await notificationService.notify([mgr.id], ev);
  assert.equal(await Notification.count({ where: { user_id: mgr.id, digest_key: 'forecast_alert:dept:9' } }), 2);
});

test('critical：不合并、写 critical=true，并绕过静音与最低级别偏好', async () => {
  auditOn();
  await NotificationPreference.create({ user_id: other.id, min_level: 'critical' });
  await NotificationMute.create({ user_id: other.id, mute_key: 'cps_redline', until: new Date(Date.now() + 86400000), reason: 'snooze' });
  const base = { type: 'cps_alert', level: 'warning', title: '客诉红线越线', muteKey: 'cps_redline', digestKey: 'cps_alert:redline' };
  const muted = await notificationService.notify([other.id], base);
  assert.equal(muted.inapp, 0, '非 critical：被静音 / 最低级别过滤');
  await notificationService.notify([other.id], { ...base, critical: true });
  await notificationService.notify([other.id], { ...base, critical: true });
  const rows = await Notification.findAll({ where: { user_id: other.id, title: '客诉红线越线' } });
  assert.equal(rows.length, 2, 'critical 两条各自成行，不合并');
  assert.ok(rows.every((r) => r.critical === true && r.digest_count === 1 && r.digest_key === null));
  const { resolveCritical } = notificationService._internal;
  assert.equal(resolveCritical({ deliveryClass: 'system_critical', level: 'critical' }), true);
  assert.equal(resolveCritical({ deliveryClass: 'business_critical', level: 'critical' }), false);
  assert.equal(resolveCritical({ critical: false, deliveryClass: 'system_critical', level: 'critical' }), false);
});

test('digest：窗口内外发只发首条（同人同键第二条只落站内）；critical 每条都外发', async (t) => {
  delete process.env.AUDIT_MODE;
  // 2026-10-16 周五 10:00（北京时间）= 工作时间
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-16T02:00:00Z') });
  const sent = [];
  t.mock.method(popoService, 'isConfigured', () => true);
  t.mock.method(popoService, 'sendTextSafe', async (args) => { sent.push(args.content); return { ok: true }; });
  try {
    // 当天日报已发，关键业务告警不再等日报
    await Notification.create({ user_id: target.id, type: 'work_reminder', title: '每日工作日报' });
    const ev = (n, extra = {}) => ({
      type: 'cps_alert', level: 'critical', deliveryClass: 'business_critical', channels: ['inapp', 'popo'],
      title: `哨兵 ${n}`, digestKey: 'cps_alert:sentinel', ...extra,
    });
    await notificationService.notify([target.id], ev(1));
    await notificationService.notify([target.id], ev(2));
    assert.equal(sent.length, 1, '窗口内同键只外发首条');
    assert.equal(await Notification.count({ where: { user_id: target.id, digest_key: 'cps_alert:sentinel' } }), 1);
    const ledger = await NotificationDelivery.findOne({ where: { category: 'throttle:digest' } });
    assert.ok(ledger && ledger.digest_key === 'cps_alert:sentinel' && ledger.window_until, '摘要窗口记账落在 notification_deliveries');
    await notificationService.notify([target.id], ev(3, { critical: true }));
    assert.equal(sent.length, 2, 'critical 立即外发、不受摘要窗口约束');
  } finally {
    t.mock.timers.reset();
  }
});

// ---------------------------------------------------------------- throttle

function freshModule(rel) {
  for (const m of ['../src/services/notificationThrottle', rel]) delete require.cache[require.resolve(m)];
  return require(rel);
}

test('节流落库：管理员告警重新加载 service（= 重启）后仍在 30 分钟窗口内被节流', async (t) => {
  delete process.env.AUDIT_MODE;
  const calls = [];
  t.mock.method(popoService, 'sendToAdmin', async (title) => { calls.push(title); return { ok: true }; });
  const key = `ni_admin_${Date.now()}`;
  const a1 = freshModule('../src/services/adminAlertService');
  assert.equal(await a1.notifyAdmin(key, '备份失败', 'x'), true);
  assert.equal(await a1.notifyAdmin(key, '备份失败', 'x'), false, '同进程窗口内节流');
  const a2 = freshModule('../src/services/adminAlertService');
  assert.equal(await a2.notifyAdmin(key, '备份失败', 'x'), false, '「重启」后仍节流');
  assert.equal(calls.length, 1);
  const row = await NotificationDelivery.findOne({ where: { key: a2._internal.throttle._rowKey(key) } });
  assert.equal(row.category, 'throttle:admin');
  assert.equal(row.status, 'sent');
  assert.ok(new Date(row.window_until).getTime() > Date.now() + 29 * 60000);
  // 窗口过期后可再发
  await row.update({ window_until: new Date(Date.now() - 1000) });
  const a3 = freshModule('../src/services/adminAlertService');
  assert.equal(await a3.notifyAdmin(key, '备份失败', 'x'), true);
  assert.equal(calls.length, 2);
});

test('节流落库：外发失败只退避 5 分钟（重启后语义不变）', async (t) => {
  delete process.env.AUDIT_MODE;
  t.mock.method(popoService, 'sendToAdmin', async () => ({ ok: false }));
  const key = `ni_admin_fail_${Date.now()}`;
  const a1 = freshModule('../src/services/adminAlertService');
  assert.equal(await a1.notifyAdmin(key, 't', 'd'), false);
  const row = await NotificationDelivery.findOne({ where: { key: a1._internal.throttle._rowKey(key) } });
  assert.equal(row.status, 'failed');
  const left = new Date(row.window_until).getTime() - Date.now();
  assert.ok(left > 4 * 60000 && left <= 5 * 60000 + 1000, `退避窗口应约 5 分钟，实际 ${left}ms`);
});

test('节流落库：notify(throttleKey) 跨实例生效；数据库不可用时退回进程内节流', async () => {
  auditOn();
  const key = `ni_notify_${Date.now()}`;
  const s1 = freshModule('../src/services/notificationService');
  const r1 = await s1.notify([staff.id], { type: 'system', title: '节流样本', throttleKey: key });
  assert.equal(r1.inapp, 1);
  const s2 = freshModule('../src/services/notificationService');
  const r2 = await s2.notify([staff.id], { type: 'system', title: '节流样本', throttleKey: key });
  assert.equal(r2.throttled, true, '重新加载后仍被节流');

  const { createThrottle } = freshModule('../src/services/notificationThrottle');
  const th = createThrottle('ni_dbdown');
  const orig = NotificationDelivery.update;
  NotificationDelivery.update = async () => { throw new Error('SQLITE_BUSY'); };
  try {
    assert.equal(await th.claim('k', 60000), true, '数据库不可用：失败开放，照常发');
    assert.equal(await th.claim('k', 60000), false, '进程内仍节流');
  } finally { NotificationDelivery.update = orig; }
});

// ---------------------------------------------------------------- inbox

test('收件箱：snooze / archive / unarchive 只能操作本人通知，参数校验', async () => {
  const n = await Notification.create({ user_id: staff.id, type: 'system', title: '收件箱样本' });
  assert.equal((await call(ctrl.snooze, other, { params: { id: n.id }, body: { minutes: 60 } })).statusCode, 404);
  assert.equal((await call(ctrl.archive, other, { params: { id: n.id } })).statusCode, 404);
  assert.equal((await call(ctrl.unarchive, other, { params: { id: n.id } })).statusCode, 404);
  assert.equal((await call(ctrl.snooze, staff, { params: { id: n.id }, body: {} })).statusCode, 400);
  assert.equal((await call(ctrl.snooze, staff, { params: { id: n.id }, body: { minutes: 0 } })).statusCode, 400);
  assert.equal((await call(ctrl.snooze, staff, { params: { id: n.id }, body: { minutes: 1.5 } })).statusCode, 400);
  assert.equal((await call(ctrl.snooze, staff, { params: { id: n.id }, body: { until: 'nope' } })).statusCode, 400);
  assert.equal((await call(ctrl.snooze, staff, { params: { id: n.id }, body: { until: new Date(Date.now() - 1000).toISOString() } })).statusCode, 400);
  assert.equal((await call(ctrl.snooze, staff, { params: { id: n.id }, body: { minutes: 7 * 1440 + 1 } })).statusCode, 400, '上限 7 天');
  const ok = await call(ctrl.snooze, staff, { params: { id: n.id }, body: { until: new Date(Date.now() + 3600000).toISOString() } });
  assert.equal(ok.body.code, 0);
  assert.ok(ok.body.data.snoozed_until);
  for (const k of ['reason', 'critical', 'snoozed_until', 'archived_at', 'digest_count']) assert.ok(k in ok.body.data, `契约字段 ${k}`);
  assert.equal(typeof ok.body.data.critical, 'boolean');
  await n.reload();
  assert.ok(n.snoozed_until);
  const untouched = await Notification.findByPk(n.id);
  assert.equal(untouched.user_id, staff.id);
});

test('收件箱：列表默认排除稍后与归档，可选包含；未读数同口径；稍后到期回到顶部', async () => {
  const u = await User.create({ username: 'ni_inbox', name: '收件人', role: 'dept_staff', status: 'active', password_hash: 'x'.repeat(20) });
  const old = await Notification.create({ user_id: u.id, type: 'system', title: '最早' });
  const mid = await Notification.create({ user_id: u.id, type: 'system', title: '中间' });
  const late = await Notification.create({ user_id: u.id, type: 'system', title: '最新' });
  await Notification.create({ user_id: staff.id, type: 'system', title: '别人的' });
  await call(ctrl.snooze, u, { params: { id: mid.id }, body: { minutes: 60 } });
  await call(ctrl.archive, u, { params: { id: old.id } });

  const titles = async (query) => (await call(ctrl.getNotifications, u, { query })).body.data.items.map((x) => x.title);
  assert.deepEqual(await titles({}), ['最新']);
  assert.deepEqual((await titles({ include_snoozed: '1' })).sort(), ['中间', '最新'].sort());
  assert.deepEqual((await titles({ include_archived: '1' })).sort(), ['最新', '最早'].sort());
  assert.deepEqual(await titles({ archived_only: '1' }), ['最早']);
  assert.equal((await call(ctrl.getUnreadCount, u)).body.data.count, 1, '未读数不计稍后与归档');

  // 稍后到期（把 snoozed_until 改到刚刚过去、但晚于「最新」的创建时间）→ 回到列表顶部
  await mid.update({ snoozed_until: new Date(Date.now() - 10) });
  await sequelize.query('UPDATE notifications SET created_at = :t WHERE id = :id', { replacements: { t: new Date(Date.now() - 60000).toISOString().replace('T', ' ').replace('Z', ' +00:00'), id: late.id } });
  assert.deepEqual(await titles({}), ['中间', '最新']);
  assert.equal((await call(ctrl.getUnreadCount, u)).body.data.count, 2);

  await call(ctrl.unarchive, u, { params: { id: old.id } });
  assert.equal((await titles({})).length, 3);
});

// ---------------------------------------------------------------- effectiveness

test('成效：近 30 天各类型发送 / 已读率 / 反馈，连续 4 周已读率 <15% 进建议名单（只建议）', async () => {
  const eff = require('../src/services/reminderEffectivenessService');
  const now = new Date('2030-01-29T00:00:00Z');
  const at = (daysAgo) => new Date(now.getTime() - daysAgo * 86400000);
  const rows = [];
  // eff_low：4 周每周 10 条、只读 1 条（10%）→ 建议
  for (let w = 0; w < 4; w += 1) for (let i = 0; i < 10; i += 1) rows.push({ user_id: staff.id, type: 'eff_low', title: 'l', created_at: at(w * 7 + 1), read_at: i === 0 ? at(w * 7) : null, feedback: i === 1 ? 'false_alarm' : null });
  // eff_gap：第 3 周没发 → 不算连续
  for (const w of [0, 1, 3]) for (let i = 0; i < 10; i += 1) rows.push({ user_id: staff.id, type: 'eff_gap', title: 'g', created_at: at(w * 7 + 2) });
  // eff_ok：每周 50% 已读
  for (let w = 0; w < 4; w += 1) for (let i = 0; i < 4; i += 1) rows.push({ user_id: staff.id, type: 'eff_ok', title: 'o', created_at: at(w * 7 + 3), read_at: i < 2 ? at(1) : null, feedback: i === 0 ? 'useful' : null, digest_count: 3 });
  await Notification.bulkCreate(rows, { silent: true });
  // bulkCreate 会覆盖 created_at，逐条回写
  const created = await Notification.findAll({ where: { type: ['eff_low', 'eff_gap', 'eff_ok'] }, order: [['id', 'ASC']] });
  for (let i = 0; i < created.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await sequelize.query('UPDATE notifications SET created_at = :t WHERE id = :id', { replacements: { t: rows[i].created_at.toISOString().replace('T', ' ').replace('Z', ' +00:00'), id: created[i].id } });
  }
  const out = await eff.notificationEffectiveness({ days: 30, now });
  const by = Object.fromEntries(out.rows.map((r) => [r.type, r]));
  assert.equal(by.eff_low.sent, 40);
  assert.equal(by.eff_low.read_rate, 10);
  assert.equal(by.eff_low.feedback.false_alarm, 4);
  assert.equal(by.eff_low.suggest, 'merge_or_stop');
  assert.equal(by.eff_low.weekly.length, 4);
  assert.equal(by.eff_gap.suggest, null, '断档周不算连续');
  assert.equal(by.eff_ok.suggest, null);
  assert.equal(by.eff_ok.read_rate, 50);
  assert.equal(by.eff_ok.events, 48, 'events = digest_count 之和');
  assert.deepEqual(out.suggestions.map((s) => s.type), ['eff_low']);
  assert.equal(out.threshold_pct, 15);
  // 只建议不停发：成效计算不修改任何通知偏好 / 静音
  assert.equal(await NotificationMute.count({ where: { mute_key: 'eff_low' } }), 0);

  const r = await call(ctrl.getEffectiveness, target, { query: { days: '30' } });
  assert.equal(r.body.code, 0);
  assert.ok(Array.isArray(r.body.data.rows) && Array.isArray(r.body.data.suggestions));
});

test('路由：effectiveness 仅管理员；snooze / archive / unarchive 已挂载', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/routes/index.js'), 'utf8');
  assert.match(src, /router\.get\('\/notifications\/effectiveness', \.\.\.auth, requireAdmin, notificationController\.getEffectiveness\)/);
  for (const a of ['snooze', 'archive', 'unarchive']) {
    assert.match(src, new RegExp(`router\\.post\\('/notifications/:id/${a}', \\.\\.\\.auth, notificationController\\.${a}\\)`));
  }
});

// ---------------------------------------------------------------- migration 026

test('迁移 026：在改造前的表结构上执行两次，列与索引齐全且幂等', async () => {
  const dbp = path.join(os.tmpdir(), `ni_mig_${Date.now()}_${process.pid}.sqlite`);
  const db = new Sequelize({ dialect: 'sqlite', storage: dbp, logging: false });
  try {
    await db.query("CREATE TABLE notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, type VARCHAR(50) NOT NULL DEFAULT 'system', level VARCHAR(16) NOT NULL DEFAULT 'info', title VARCHAR(255) NOT NULL, body TEXT, link VARCHAR(255), data_json TEXT, read_at DATETIME, created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL, feedback VARCHAR(16), feedback_at DATETIME)");
    await db.query('CREATE TABLE notification_deliveries (key VARCHAR(64) PRIMARY KEY, receiver_hash VARCHAR(64) NOT NULL, category VARCHAR(32) NOT NULL, status VARCHAR(16) NOT NULL, message_id VARCHAR(255), error_code VARCHAR(100), created_at DATETIME NOT NULL, updated_at DATETIME NOT NULL)');
    await db.query("INSERT INTO notifications (user_id, title, created_at, updated_at) VALUES (1, '旧行', '2026-10-01', '2026-10-01')");
    const { helpers } = require('../src/migrations/run');
    const list = require('../src/migrations/migrations').filter((m) => m.id.startsWith('026'));
    assert.deepEqual(list.map((m) => m.id), ['026a_notifications_inbox', '026b_notification_deliveries_window']);
    for (let i = 0; i < 2; i += 1) for (const m of list) await m.up(db, helpers); // eslint-disable-line no-await-in-loop
    const [cols] = await db.query('PRAGMA table_info(notifications)');
    const names = cols.map((c) => c.name);
    for (const c of ['reason', 'critical', 'snoozed_until', 'archived_at', 'digest_key', 'digest_count']) assert.ok(names.includes(c), c);
    assert.equal(new Set(names).size, names.length, '不应出现重复列');
    const [[old]] = await db.query("SELECT critical, digest_count, reason FROM notifications WHERE title = '旧行'");
    assert.equal(Number(old.critical), 0);
    assert.equal(Number(old.digest_count), 1);
    assert.equal(old.reason, null);
    const [dcols] = await db.query('PRAGMA table_info(notification_deliveries)');
    for (const c of ['digest_key', 'window_until']) assert.ok(dcols.some((x) => x.name === c), c);
    for (const idx of ['notifications_user_digest_key', 'notifications_type_created_at']) {
      assert.equal(await helpers.indexExists(db, idx), true, idx);
    }
    // 全新库（表还没建）：返回 false，不记 applied，等 sync 建表后下次启动再补
    const empty = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    for (const m of list) assert.equal(await m.up(empty, helpers), false); // eslint-disable-line no-await-in-loop
    await empty.close();
  } finally {
    await db.close();
    fs.rmSync(dbp, { force: true });
  }
});
