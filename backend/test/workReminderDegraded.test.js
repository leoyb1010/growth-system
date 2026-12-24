/**
 * M1：工作日报构建上下文时「读失败 ≠ 无信号」。
 * L8：启动补偿走 safeCron.runOnce(与定时任务同一个键)，当天已跑过就不再补。
 *
 * 旧代码：Kpi.findAll 失败被 `.catch(() => [])` 吞成空数组，非目标账号的管理员拿到一份零信号日报，
 * suppressReason 判 'no_signal' → 当天被静默；补偿直接调 pushDailyWorkReminders，不认 scheduled_runs。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.GROWTH_PUSH_TARGET_USERNAME = 'degraded_target';
delete process.env.AUDIT_MODE;

const moment = require('moment');
const { sequelize, Kpi, ScheduledRun } = require('../src/models');
const adminAlert = require('../src/services/adminAlertService');
const cpsSentinelService = require('../src/services/cpsSentinelService');
const cpsAlertService = require('../src/services/cpsAlertService');
const safeCron = require('../src/services/safeCron');
const { todayString } = require('../src/utils/businessDate');
const workReminderService = require('../src/services/workReminderService');
const cpsCronService = require('../src/services/cpsCronService');

const { buildRunContext, buildDailyReport, suppressReason, degradedBlock, startupCompensation, DAILY_CRON } = workReminderService._internal;

// Node 22 的隔离测试进程用 stdout 传输二进制事件。两条启动补偿日志与事件落在同一批
// 输出时会导致反序列化失败。改走测试诊断通道，保留日志和全部业务断言。
test.beforeEach(t => {
  t.mock.method(console, 'log', (...args) => t.diagnostic(require('node:util').format(...args)));
});

const alerts = [];
const origNotifyAdmin = adminAlert.notifyAdmin;
const origRunSentinel = cpsSentinelService.runSentinel;

test.before(async () => {
  await sequelize.sync({ force: true });
  adminAlert.notifyAdmin = async (key, title, detail) => { alerts.push({ key, title, detail }); return true; };
  // 哨兵与本用例无关：返回空结果，避免 90 天扫描
  cpsSentinelService.runSentinel = async (date) => ({ date, anomalies: [], summary: { total: 0, bad: 0, stale: 0, blank: 0 } });
});
test.after(async () => {
  adminAlert.notifyAdmin = origNotifyAdmin;
  cpsSentinelService.runSentinel = origRunSentinel;
  await sequelize.close();
});

// 非推送目标的部门经理：名下没有项目/行动项，正常情况下零信号 → 降噪不发。
// （非目标账号的 admin 会被 ownerView 视作普通成员，经营数据只有公司负责人与部门经理看。）
const admin = { id: 9001, username: 'degraded_mgr', name: '部门经理', role: 'dept_manager', dept_id: 1 };
const staff = { id: 9002, username: 'degraded_staff', name: '成员', role: 'dept_staff', dept_id: 1 };

test('基线：读库全部成功 → 无「数据不全」板块（守卫不误报）', async () => {
  alerts.length = 0;
  const ctx = await buildRunContext();
  assert.deepEqual(ctx.degraded, []);
  assert.equal(degradedBlock(admin, ctx), null);
  assert.equal(alerts.length, 0);
});

test('KPI 读失败：部门经理日报置顶「数据不全」、不被降噪、不算「今日正常」，并告警管理员', async () => {
  alerts.length = 0;
  const orig = Kpi.findAll;
  Kpi.findAll = async () => { throw new Error('SQLITE_BUSY: database is locked'); };
  let ctx;
  try { ctx = await buildRunContext(); } finally { Kpi.findAll = orig; }

  assert.equal(ctx.degraded.length, 1);
  assert.equal(ctx.degraded[0].key, 'kpis');
  const rep = await buildDailyReport(admin, ctx);
  assert.match(rep.conclusion, /^数据不全：KPI 读取失败/, `结论第一条必须是数据不全（实际：${rep.conclusion}）`);
  assert.ok(rep.signalCount > 0, '读失败必须计为信号');
  assert.ok(rep.focus > 0, '标题不能写「今日正常」');
  assert.equal(suppressReason(admin, rep, {}), null, '读失败的日报不得被降噪静默');
  assert.match(rep.popoText, /数据不全：KPI 读取失败，相关板块按空数据处理，不代表今日正常/);

  assert.equal(alerts.length, 1, '构建末尾合并告警一次');
  assert.match(alerts[0].title, /KPI/);
  assert.match(alerts[0].detail, /SQLITE_BUSY/);

  // 与 KPI 无关的普通成员不看经营数据：不提示（audience 收窄）
  assert.equal(degradedBlock(staff, ctx), null);
});

test('惰性块（经营预测）读失败也记降级并单独告警', async () => {
  alerts.length = 0;
  const ctx = await buildRunContext();
  const fs = require('../src/services/dashboardForecastService');
  const orig = fs.getForecast;
  fs.getForecast = async () => { throw new Error('forecast boom'); };
  try { assert.equal(await ctx.getForecast(null), null); } finally { fs.getForecast = orig; }
  assert.ok(ctx.degraded.some((d) => d.key === 'forecast'));
  assert.equal(alerts.length, 1);
  const b = degradedBlock(admin, ctx);
  assert.ok(b && b.lines[0].includes('经营预测'));
});

test('节假日漏检补查失败：不再当成「那天没异动」，失败日期交给调用方', async () => {
  const { missedSentinelDays } = workReminderService._internal;
  const failed = [];
  cpsSentinelService.runSentinel = async (date) => { if (date === '2026-10-03') throw new Error('scan failed'); return { anomalies: [] }; };
  try {
    const out = await missedSentinelDays('2026-10-08', (date, e) => failed.push([date, e.message]));
    assert.deepEqual(out, []);
    assert.deepEqual(failed, [['2026-10-03', 'scan failed']]);
  } finally {
    cpsSentinelService.runSentinel = async (date) => ({ date, anomalies: [], summary: { total: 0, bad: 0, stale: 0, blank: 0 } });
  }
});

test('L8 工作日报启动补偿：走 runOnce(40 9 * * *)；当天定时已 done → 跳过，不再重推', async () => {
  assert.equal(DAILY_CRON, '40 9 * * *');
  const keys = [];
  const origRunOnce = safeCron.runOnce;
  safeCron.runOnce = (name, fn) => { keys.push(name); return origRunOnce(name, fn); };
  try {
    await ScheduledRun.create({ key: `${DAILY_CRON}:${todayString()}`, status: 'done' });
    const at = moment('2026-10-16 10:05', 'YYYY-MM-DD HH:mm');
    const r = await startupCompensation(at, '2026-10-16');
    assert.deepEqual(keys, [DAILY_CRON]);
    assert.equal(r && r.skipped, true, '同键已完成：补偿不重复推送');

    keys.length = 0;
    assert.deepEqual(await startupCompensation(moment('2026-10-16 09:10', 'YYYY-MM-DD HH:mm'), '2026-10-16'), { skipped: 'window' });
    assert.deepEqual(await startupCompensation(moment('2026-10-17 10:10', 'YYYY-MM-DD HH:mm'), '2026-10-17'), { skipped: 'window' }, '周六不补');
    assert.deepEqual(keys, []);
  } finally {
    safeCron.runOnce = origRunOnce;
    await ScheduledRun.destroy({ where: {} });
  }
});

test('L8 CPS 启动补偿：09:00 前不占键；之后走 runOnce(0 9 * * *)，与定时互斥', async () => {
  const { startupCompensation: cpsComp, DAILY_CRON: CPS_CRON } = cpsCronService._internal;
  assert.equal(CPS_CRON, '0 9 * * *');
  const keys = [];
  const origRunOnce = safeCron.runOnce;
  safeCron.runOnce = async (name) => { keys.push(name); return { skipped: true }; };
  try {
    // 00:30Z = 08:30 上海
    assert.deepEqual(await cpsComp(new Date('2026-10-16T00:30:00Z')), { skipped: 'before_cron' });
    assert.deepEqual(keys, []);
    await cpsComp(new Date('2026-10-16T02:00:00Z'));
    assert.deepEqual(keys, ['0 9 * * *']);
  } finally { safeCron.runOnce = origRunOnce; }
});

test('M1 CPS 补偿里哨兵失败：告警管理员，不再 catch 成 null 当「无异动」', async () => {
  alerts.length = 0;
  const { compensationJob } = cpsCronService._internal;
  const origCheck = cpsAlertService.checkAlertsForDate;
  cpsAlertService.checkAlertsForDate = async () => [];
  cpsSentinelService.runSentinel = async () => { throw new Error('redline exploded'); };
  try {
    const r = await compensationJob();
    assert.equal(r.sentinel, null);
    assert.equal(r.sentinel_error, 'redline exploded');
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].key, 'cps_sentinel_failed');
    assert.match(alerts[0].detail, /不代表没有异动/);
  } finally {
    cpsAlertService.checkAlertsForDate = origCheck;
    cpsSentinelService.runSentinel = async (date) => ({ date, anomalies: [], summary: { total: 0, bad: 0, stale: 0, blank: 0 } });
  }
});

test('日报标题：没有待办但有经营信号时不写「今日正常」', () => {
  const { dailyTitle } = require('../src/services/workReminderService')._internal;
  assert.match(dailyTitle({ focus: 2, signalCount: 5 }), /2 项需关注/);
  assert.match(dailyTitle({ focus: 0, signalCount: 3 }), /3 条经营信号/);
  assert.match(dailyTitle({ focus: 0, signalCount: 0 }), /今日正常/);
});

test('渠道账号的每日提醒：不给任何内部项目，也不报错；部门经理照常看到本部门项目', async () => {
  const { Department, User, Project } = require('../src/models');
  const m = new Date().getMonth();
  const quarter = m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
  const year = Number(todayString().slice(0, 4));
  const dept = await Department.create({ name: '提醒测试部门' });
  const owner = await User.create({ username: 'rem_owner', name: '内部负责人', password_hash: 'x', role: 'dept_manager', dept_id: dept.id, status: 'active' });
  const channel = await User.create({ username: 'rem_channel', name: '渠道商', password_hash: 'x', role: 'cps_channel_user', dept_id: dept.id, status: 'active' });
  await Project.create({ name: '内部风险项目', type: '渠道合作', dept_id: dept.id, quarter, year, status: '风险', owner_user_id: owner.id, creator_id: owner.id, owner_name: owner.name, updated_at: new Date() });

  const out = await workReminderService.buildRemindersForUser(channel.toJSON());
  assert.equal(out.count, 0);
  assert.ok(!JSON.stringify(out).includes('内部风险项目'), '渠道账号不得看到内部项目名');

  const mgr = await workReminderService.buildRemindersForUser(owner.toJSON());
  assert.ok(JSON.stringify(mgr).includes('内部风险项目'), '部门经理照常看到本部门风险项目');
});
