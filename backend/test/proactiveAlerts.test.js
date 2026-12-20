/**
 * 主动提醒：节假日日历、关键业务外发、重复告警收口、哨兵记忆、通知反馈静音。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
delete process.env.AUDIT_MODE;
// 2026-10 业务负责人路由：CPS 告警内部组不再含「全部管理员」，公司级负责人 = 推送目标账号
process.env.GROWTH_PUSH_TARGET_USERNAME = 'proactive_target';

const holidays = require('../src/utils/cnHolidays');
const { sequelize, User, Notification, NotificationMute, CpsAlertEvent, CpsChannel, CpsProduct } = require('../src/models');
const notificationService = require('../src/services/notificationService');
const popoDelivery = require('../src/services/popoDeliveryService');
const cpsAlertService = require('../src/services/cpsAlertService');
const cpsSentinelService = require('../src/services/cpsSentinelService');
const alertMemory = require('../src/services/alertMemoryService');
const workReminderService = require('../src/services/workReminderService');
const notificationController = require('../src/controllers/notificationController');

let target; let ch; let pr;
test.before(async () => {
  await sequelize.sync({ force: true });
  ch = [await CpsChannel.create({ code: 'pa_c1', name: '渠道一' })];
  pr = [];
  for (const code of ['pa_p1', 'pa_p2', 'pa_p3']) pr.push(await CpsProduct.create({ code, name: code }));
  target = await User.create({ username: 'proactive_target', name: '目标', password_hash: 'x'.repeat(20), role: 'admin', status: 'active', email: 'target@example.invalid' });
});
test.after(() => sequelize.close());

const fakeRes = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const setCreatedAt = (id, iso) => sequelize.query('UPDATE notifications SET created_at = :d WHERE id = :id', { replacements: { d: new Date(iso), id } });

test('节假日日历：法定假日不上班，调休日上班，无日历年份退回周一至周五', () => {
  assert.equal(holidays.isWorkday('2026-10-04'), false, '国庆周日');
  assert.equal(holidays.isWorkday('2026-10-05'), false, '国庆周一');
  assert.equal(holidays.isWorkday('2026-10-08'), true, '节后周四');
  assert.equal(holidays.isWorkday('2026-10-10'), true, '调休周六');
  assert.equal(holidays.isWorkday('2026-09-20'), true, '调休周日');
  assert.equal(holidays.isWorkday('2026-09-25'), false, '中秋周五');
  assert.equal(holidays.isWorkday('2026-02-14'), true, '春节前调休周六');
  assert.equal(holidays.isWorkday('2025-10-08'), false, '2025 国庆中秋第八天');
  assert.equal(holidays.previousWorkday('2026-10-08'), '2026-09-30');
  assert.equal(holidays.previousWorkday('2026-10-12'), '2026-10-10');
  assert.equal(holidays.hasCalendar(2027), true);
  assert.equal(holidays.hasCalendar(2028), false);
  assert.equal(holidays.isWorkday('2028-03-03'), true);
  assert.equal(holidays.isWorkday('2028-03-04'), false);
  assert.equal(holidays.isWorkday('2027-03-03'), true);
  assert.equal(holidays.isWorkday('2027-03-06'), false);
  assert.throws(() => holidays.isWorkday('2026/10/08'));
});

test('外发闸门：节假日与周末不发，调休日照发；关键业务只发目标账号、不发渠道', () => {
  const at = (iso) => new Date(iso);
  const summary = { kind: 'daily_summary', target: true };
  assert.equal(popoDelivery.canDeliver('a@x', summary, at('2026-10-05T02:00:00Z')), false, '国庆周一 10:00');
  assert.equal(popoDelivery.canDeliver('a@x', summary, at('2026-10-10T02:00:00Z')), true, '调休周六 10:00');
  assert.equal(popoDelivery.canDeliver('a@x', summary, at('2026-10-08T11:00:00Z')), false, '19:00 下班后');
  const biz = { kind: 'critical_business', target: true };
  assert.equal(popoDelivery.canDeliver('a@x', biz, at('2026-10-08T02:00:00Z')), true);
  assert.equal(popoDelivery.canDeliver('a@x', biz, at('2026-10-04T02:00:00Z')), false);
  assert.equal(popoDelivery.canDeliver('a@x', { ...biz, target: false }, at('2026-10-08T02:00:00Z')), false);
  assert.equal(popoDelivery.canDeliver('a@x', { ...biz, external: true }, at('2026-10-08T02:00:00Z')), false);
});

test('关键业务外发：同一告警当天只发一次，每人每天封顶', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-08T03:00:00Z') });
  const now = new Date();
  let sent = 0;
  const transport = async () => { sent += 1; return { messageId: `m${sent}` }; };
  const send = (key) => popoDelivery.deliver({ receiver: 'cap@example.invalid', policy: { kind: 'critical_business', target: true, key }, transport, now });
  await send('alert-1');
  assert.equal((await send('alert-1')).reason, 'deduplicated');
  for (let i = 2; i <= popoDelivery.BUSINESS_DAILY_CAP; i++) await send(`alert-${i}`);
  assert.equal(sent, popoDelivery.BUSINESS_DAILY_CAP);
  assert.equal((await send('alert-over-cap')).reason, 'daily_cap');
  assert.equal(sent, popoDelivery.BUSINESS_DAILY_CAP);
});

test('关键业务告警：当天工作日报发出之前只落站内，由日报一并送达', async (t) => {
  const { workReminderPendingToday } = notificationService._internal;
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-08T01:10:00Z') });
  assert.deepEqual([...await workReminderPendingToday([{ user_id: target.id }])], [target.id]);
  await Notification.create({ user_id: target.id, type: 'work_reminder', title: '每日工作日报' });
  assert.deepEqual([...await workReminderPendingToday([{ user_id: target.id }])], []);
  t.mock.timers.setTime(new Date('2026-10-04T02:00:00Z').getTime());
  assert.deepEqual([...await workReminderPendingToday([{ user_id: target.id }])], [], '节假日没有日报，不拦');
});

test('CPS 告警：持续越线只记录不重复推送，升级才推；旧事件收口', async () => {
  const calls = [];
  const orig = notificationService.notify;
  notificationService.notify = async (ids, evt) => { calls.push(evt); return { inapp: ids.length }; };
  const flush = () => new Promise((r) => setTimeout(r, 30));
  try {
    const base = { rule_code: 'R_REFUND', channel_id: ch[0].id, product_id: pr[0].id, metric: 'refund_rate', metric_value: 0.3, threshold_value: 0.2, title: 't', message: 'm' };
    const d1 = await cpsAlertService.raiseAlert({ ...base, stat_date: '2026-10-01', level: 'warning' });
    await flush();
    const d2 = await cpsAlertService.raiseAlert({ ...base, stat_date: '2026-10-02', level: 'warning' });
    await flush();
    assert.equal(calls.length, 1, '第二天同级别不再推送');
    assert.equal((await CpsAlertEvent.findByPk(d1.id)).status, 'closed');
    assert.equal((await CpsAlertEvent.findByPk(d2.id)).status, 'open');
    await cpsAlertService.raiseAlert({ ...base, stat_date: '2026-10-03', level: 'critical' });
    await flush();
    assert.equal(calls.length, 2, '升级为严重时再推一次');
    assert.equal(calls[1].muteKey, `cps_alert:R_REFUND:${ch[0].id}:${pr[0].id}`);
    assert.equal(calls[1].deliveryClass, 'business_critical');
    assert.equal(await CpsAlertEvent.count({ where: { rule_code: 'R_REFUND', status: 'open' } }), 1);
  } finally { notificationService.notify = orig; }
});

test('CPS 告警自动关闭：当天有数且已回落的组合关闭，没数据的保持', async () => {
  const mk = (channel_id, product_id) => CpsAlertEvent.create({ rule_code: 'R_AUTO', level: 'warning', stat_date: '2026-10-01', channel_id, product_id, title: 't', message: 'm', status: 'open' });
  const c = ch[0].id; const [p1, p2, p3] = pr.map((p) => p.id);
  const recovered = await mk(c, p1); const noData = await mk(c, p2); const still = await mk(c, p3);
  const closed = await cpsAlertService.__private.autoCloseRecovered({ code: 'R_AUTO' }, '2026-10-02', new Set([`${c}:${p1}`, `${c}:${p3}`]), new Set([`${c}:${p3}`]));
  assert.equal(closed, 1);
  assert.equal((await CpsAlertEvent.findByPk(recovered.id)).status, 'closed');
  assert.equal((await CpsAlertEvent.findByPk(noData.id)).status, 'open');
  assert.equal((await CpsAlertEvent.findByPk(still.id)).status, 'open');
});

const sentinelResult = () => ({
  date: '2026-10-07', no_data: false, redline: null, upcoming_intel: [], blank_fields: [],
  stale_channels: [{ channel_id: 5, channel: '渠道B', last_date: '2026-10-01', days: 6 }],
  anomalies: [
    { scope: '整体', metric: 'new_sign_count', metric_label: '新签', kind: 'persistent', direction: 'down', is_bad: true, persist_days: 10, since: '2026-09-28', value: 0, baseline: 100, pct_change: -100 },
    { scope: '整体', metric: 'renewal_count', metric_label: '续费', direction: 'down', is_bad: true, value: 1, baseline: 10, pct_change: -90, z: -5 },
  ],
});

test('哨兵简报：已提醒过的异动折成一行「持续中」，没有新增时明说', () => {
  const r = sentinelResult();
  const fp = alertMemory.sentinelFingerprint(r.anomalies[0]);
  const text = cpsSentinelService.formatReport(r, { known: new Set([fp]) });
  assert.match(text, /续费 ↓90%/);
  assert.doesNotMatch(text, /新签 持续低于常态/);
  assert.match(text, /持续中 1 项.*整体新签/);
  const all = new Set(cpsSentinelService.reportFingerprints(r, null).fingerprints);
  const quiet = cpsSentinelService.formatReport(r, { known: all });
  assert.match(quiet, /今日无新增异动。持续中 3 项/);
  assert.deepEqual(cpsSentinelService.reportFingerprints(r, new Set([fp])).new_fingerprints.length, 2);
  assert.equal(cpsSentinelService.formatReport(r), cpsSentinelService.formatReport(r, {}), '不传记忆时行为不变');
});

test('哨兵记忆只认工作日送达的提醒：假期里的站内通知不算已提醒', async () => {
  const fpWork = 'sentinel:整体|new_sign|persistent|down';
  const fpHoliday = 'sentinel:整体|renewal|spike|down';
  const a = await Notification.create({ user_id: target.id, type: 'cps_alert', title: 's1', data_json: JSON.stringify({ new_fingerprints: [fpWork] }) });
  const b = await Notification.create({ user_id: target.id, type: 'cps_alert', title: 's2', data_json: JSON.stringify({ new_fingerprints: [fpHoliday] }) });
  await setCreatedAt(a.id, '2026-09-30T09:00:00+08:00');
  await setCreatedAt(b.id, '2026-10-03T09:00:00+08:00');
  const known = await alertMemory.knownSentinelFingerprints(target.id, new Date('2026-10-08T09:40:00+08:00'));
  assert.equal(known.has(fpWork), true);
  assert.equal(known.has(fpHoliday), false);
});

test('反馈：误报静音告警键，静音期内同一告警不再投递；有用只记录', async () => {
  const n = await notificationService.notify([target.id], { type: 'cps_alert', channels: ['inapp'], level: 'warning', title: '退款率越线', muteKey: 'cps_alert:R_X:1:2' });
  assert.equal(n.inapp, 1);
  const row = await Notification.findOne({ where: { title: '退款率越线' } });
  assert.deepEqual(JSON.parse(row.data_json).mute_keys, ['cps_alert:R_X:1:2']);

  const res = fakeRes();
  await notificationController.submitFeedback({ params: { id: row.id }, body: { kind: 'false_alarm' }, user: { id: target.id } }, res);
  assert.equal(res.body.code, 0);
  assert.equal(res.body.data.muted_count, 1);
  const reloaded = await Notification.findByPk(row.id);
  assert.equal(reloaded.feedback, 'false_alarm');
  assert.ok(reloaded.read_at);
  assert.equal(await NotificationMute.count({ where: { user_id: target.id, mute_key: 'cps_alert:R_X:1:2' } }), 1);

  const again = await notificationService.notify([target.id], { type: 'cps_alert', channels: ['inapp'], level: 'warning', title: '退款率越线', muteKey: 'cps_alert:R_X:1:2' });
  assert.equal(again.inapp, 0);

  const other = fakeRes();
  await notificationController.submitFeedback({ params: { id: row.id }, body: { kind: 'bogus' }, user: { id: target.id } }, other);
  assert.equal(other.statusCode, 400);
  const stranger = fakeRes();
  await notificationController.submitFeedback({ params: { id: row.id }, body: { kind: 'useful' }, user: { id: target.id + 999 } }, stranger);
  assert.equal(stranger.statusCode, 404);
});

test('日报窗口按工作日日历：节后第一天覆盖整个长假，补查每个漏检的数据日', async () => {
  const { forecastAlertWindowStart, missedSentinelDays, isFirstWorkdayOfWeek } = workReminderService._internal;
  const w = forecastAlertWindowStart(new Date('2026-10-08T09:40:00'));
  assert.equal(w.days, 8);
  assert.equal(w.start.getDate(), 30);

  const orig = cpsSentinelService.runSentinel;
  const asked = [];
  cpsSentinelService.runSentinel = async (date) => { asked.push(date); return { anomalies: date === '2026-10-03' ? sentinelResult().anomalies : [] }; };
  try {
    const missed = await missedSentinelDays('2026-10-08');
    assert.deepEqual(asked, ['2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06']);
    assert.equal(missed.length, 1);
    assert.equal(missed[0].anomalies.length, 1, '只收单日异动，持续偏离由昨天的检测覆盖');
    asked.length = 0;
    await missedSentinelDays('2026-10-12');
    assert.deepEqual(asked, ['2026-10-10']);
    asked.length = 0;
    await missedSentinelDays('2026-10-13');
    assert.deepEqual(asked, []);
  } finally { cpsSentinelService.runSentinel = orig; }

  assert.equal(isFirstWorkdayOfWeek('2026-10-05'), false, '周一放假');
  assert.equal(isFirstWorkdayOfWeek('2026-10-08'), true, '节后周四是本周第一个工作日');
  assert.equal(isFirstWorkdayOfWeek('2026-10-10'), false);
  assert.equal(isFirstWorkdayOfWeek('2026-10-12'), true);
});
