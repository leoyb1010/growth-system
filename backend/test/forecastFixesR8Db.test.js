/**
 * 2026-09-04 预测 / CPS 后端修复（第八轮）：触库 / 接口 / 定时任务层回归
 *  M3 日报「预测告警」块窗口：周一取上周五 00:00 起（周五/六晚 18:30 建的事件不再永远进不了日报）
 *  L1 /cps/forecast 非法 id 列表 → 400（与 cohort 端点一致，不再静默按全量返回）
 *  L2 estimateRetention：池衰减口径不可判定（null）时只用退款口径，不进 min
 *  L6 Excel 导入 KPI 后登记快照重拍（与 kpiController 四个入口同款）
 *  L7 CPS 每日三段各自独立：预警检测抛错不掐掉哨兵与队列断档，各自外发
 *  L8 四个 init 注册的 6 处 cron 都带 recoverMissedExecutions + Asia/Shanghai（动态核对）
 *  L9 周报环比按可比世代：v7 vs v8 给数字，v4 vs v8 标不可比
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const moment = require('moment');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

// 先把外发替换掉再 require 各服务：跑测试不该真的往 POPO 发东西
const pushTargetService = require('../src/services/pushTargetService');
const adminAlertService = require('../src/services/adminAlertService');
const sentNotify = [];
pushTargetService.notifyTarget = async (payload) => { sentNotify.push(payload); return { inapp: 1, popo: 0 }; };
pushTargetService.isTargetUser = () => true;
const adminNotes = [];
adminAlertService.notifyAdmin = async (code, title, detail) => { adminNotes.push({ code, title, detail }); return { ok: true }; };

const {
  sequelize, Department, ForecastAlertEvent, ForecastSnapshot, CpsChannel, CpsProduct, CpsDailyMetric, Kpi,
} = require('../src/models');
const cpsController = require('../src/controllers/cpsController');
const importController = require('../src/controllers/importController');
const forecastSnapshotService = require('../src/services/forecastSnapshotService');
const forecastDigestService = require('../src/services/forecastDigestService');
const workReminderService = require('../src/services/workReminderService');
const cpsCronService = require('../src/services/cpsCronService');
const cpsAlertService = require('../src/services/cpsAlertService');
const cpsSentinelService = require('../src/services/cpsSentinelService');
const cpsCohortForecastService = require('../src/services/cpsCohortForecastService');
const retention = require('../src/services/cpsRetentionModel');

/** 最小 res 桩：记录 status / json */
function fakeRes() {
  const r = { statusCode: 200, body: null };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}
function adminReq(query) {
  return {
    query,
    user: { id: 1, username: 'admin', name: '管理员' },
    access: { role: 'admin', username: 'admin', permissions: ['cps.read', 'cps.admin'] },
    dataScope: { type: 'all', where: {} },
  };
}

test.before(async () => {
  await sequelize.sync({ force: true });
  await Department.create({ id: 1, name: '拓展组' });
});
test.after(async () => { await sequelize.close(); });

/* =============================== M3 =============================== */

test('M3 窗口起点：周一取上周五 00:00，其余工作日取昨天 00:00（周末按周五）', () => {
  const { forecastAlertWindowStart } = workReminderService._internal;
  const at = (s) => forecastAlertWindowStart(new Date(s));
  const fmt = (d) => moment(d).format('YYYY-MM-DD HH:mm');
  assert.equal(fmt(at('2026-09-07T09:40:00').start), '2026-09-04 00:00', '周一 → 上周五 00:00');
  assert.equal(at('2026-09-07T09:40:00').days, 3);
  assert.equal(fmt(at('2026-09-08T09:40:00').start), '2026-09-07 00:00', '周二 → 周一 00:00');
  assert.equal(at('2026-09-08T09:40:00').days, 1);
  assert.equal(fmt(at('2026-09-11T09:40:00').start), '2026-09-10 00:00', '周五 → 周四 00:00');
  assert.equal(fmt(at('2026-09-05T09:40:00').start), '2026-09-04 00:00', '周六（手动触发）→ 周五');
  assert.equal(fmt(at('2026-09-06T09:40:00').start), '2026-09-04 00:00', '周日（手动触发）→ 周五');
});

test('M3 周一日报收进周五 / 周六 / 周日 18:30 建的预测告警；周四的不重复；周二只看周一', async () => {
  const mk = (indicator, iso) => ForecastAlertEvent.create({
    rule_code: 'FC_P50_YEAR_DROP', level: 'warning', snapshot_date: iso.slice(0, 10),
    scope_type: 'company', scope_id: 0, indicator, metric: 'p50_year_drop_pct',
    title: `[全年预测显著下修] 公司 · ${indicator}`, message: `${indicator} 全年预测 P50 下修`, status: 'open',
    created_at: new Date(iso),
  });
  await mk('THU指标', '2026-09-03T18:30:00');
  await mk('FRI指标', '2026-09-04T18:30:00');
  await mk('SAT指标', '2026-09-05T18:30:00');
  await mk('SUN指标', '2026-09-06T18:30:00');
  // 桩：created_at 必须按给定时间落库（否则下面的断言无意义）
  const thu = await ForecastAlertEvent.findOne({ where: { indicator: 'THU指标' }, raw: true });
  assert.equal(moment(thu.created_at).format('YYYY-MM-DD'), '2026-09-03');

  const admin = { id: 1, username: 'admin', role: 'admin' };
  const { forecastAlertsBlock } = workReminderService._internal;
  const mon = await forecastAlertsBlock(admin, { now: new Date('2026-09-07T09:40:00') });
  assert.ok(mon, '周一必须有预测告警块');
  const text = mon.lines.join('\n');
  assert.match(text, /FRI指标/, '周五 18:30 建的事件此前永远进不了任何日报');
  assert.match(text, /SAT指标/, '周六 18:30 建的同样');
  assert.match(text, /SUN指标/);
  assert.ok(!/THU指标/.test(text), '周四的已经在周五日报里出过，不重复');
  assert.match(mon.heading, /近 3 日/);

  // 周二：昨天（周一）00:00 起 → 上面四条都不在窗口内
  const tue = await forecastAlertsBlock(admin, { now: new Date('2026-09-08T09:40:00') });
  assert.equal(tue, null);
  // 周五：周四 00:00 起 → 周四那条在窗口内（窗口只有下界，事件不会建在未来，这里不断言上界）
  const fri = await forecastAlertsBlock(admin, { now: new Date('2026-09-04T09:40:00') });
  assert.ok(fri && /THU指标/.test(fri.lines.join('\n')), '周四 18:30 建的事件进周五日报');
  assert.match(fri.heading, /近一日/);

  // 对照：旧规则「昨天 00:00」在周一会把周五、周六两晚的事件全部漏掉
  const legacyStart = moment('2026-09-07T09:40:00').subtract(1, 'day').startOf('day');
  assert.ok(moment('2026-09-05T18:30:00').isBefore(legacyStart), '周六 18:30 < 周日 00:00：旧窗口漏掉');
  assert.ok(moment('2026-09-04T18:30:00').isBefore(legacyStart), '周五 18:30 同样漏掉');
});

/* =============================== L1 =============================== */

test('L1 /cps/forecast 非法 id 列表 → 400 明说，不再静默按全量返回', async () => {
  for (const [q, re] of [
    [{ channel_ids: 'abc' }, /channel_ids 必须是正整数/],
    [{ channel_ids: 'NaN' }, /channel_ids 必须是正整数/],
    [{ product_ids: '0,-1' }, /product_ids 必须是正整数/],
    [{ target_product_ids: 'x' }, /target_product_ids 必须是正整数/],
  ]) {
    const res = fakeRes();
    await cpsController.getForecast(adminReq(q), res);
    assert.equal(res.statusCode, 400, `${JSON.stringify(q)} 应当 400，实际 ${res.statusCode}`);
    assert.match(res.body.message, re, `${JSON.stringify(q)} 的报错文案不对：${res.body.message}`);
  }
  // 合法 / 空值照常（空库 → insufficient_data 的正常响应，不是 400）
  for (const q of [{ channel_ids: '1,2' }, { channel_ids: '' }, { product_ids: '3' }, {}]) {
    const res = fakeRes();
    await cpsController.getForecast(adminReq(q), res);
    assert.equal(res.statusCode, 200, `${JSON.stringify(q)} 应正常返回，实际 ${res.statusCode}: ${res.body && res.body.message}`);
    assert.equal(res.body.code, 0);
    assert.equal(res.body.data.insufficient_data, true);
  }
});

/* =============================== L2 =============================== */

test('L2 estimateRetention：池衰减口径算出 >1 → null 被跳过，只用退款口径（不进 min）', async () => {
  const ch = await CpsChannel.create({ code: 'chR', name: '渠道R', status: 'active' });
  const pr = await CpsProduct.create({ code: 'prR', name: '产品R', unit_price: 49.9, status: 'active' });
  const price = 49.9;
  const rows = [];
  for (let i = 0; i < 28; i++) {
    const date = new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10);   // 2026-07-01 起 28 天
    const rc = i < 21 ? 1000 : 1200;     // 新签为 0 而续费单在涨：池衰减口径 >1（不可判定）
    rows.push({
      stat_date: date, channel_id: ch.id, product_id: pr.id,
      new_sign_count: 0, new_refund_count: 0, renewal_count: rc, renewal_refund_count: 100, after_sale_refund_count: 0,
      unit_price: price, new_sign_amount: 0, new_refund_amount: 0,
      renewal_amount: rc * price, renewal_refund_amount: 100 * price,
      actual_count: rc, actual_amount: rc * price,
    });
  }
  await CpsDailyMetric.bulkCreate(rows);
  const r = await retention.estimateRetention({ channel_ids: [ch.id] }, '2026-07-01', '2026-07-28');
  assert.equal(r.detail.by_pool_decay, null, '>1 必须是 null，而不是夹成 1.0');
  // 退款口径：流失 2800 / 29400 ≈ 9.5% → 留存 ≈ 0.905
  assert.ok(r.detail.by_refund > 0.89 && r.detail.by_refund < 0.92, `退款口径应≈0.905，实际 ${r.detail.by_refund}`);
  assert.equal(r.source, 'refund', 'null 那一路被跳过，来源只剩退款口径');
  assert.equal(r.monthly_retention, r.detail.by_refund);
});

/* =============================== L6 =============================== */

async function writeXlsx(rows) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('核心指标');
  rows.forEach((r) => ws.addRow(r));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-import-'));
  const p = path.join(dir, 'kpi.xlsx');
  await wb.xlsx.writeFile(p);
  return p;
}
const KPI_HEADER = ['部门', '季度', '年份', '指标名', '目标值', '完成值', '单位'];

test('L6 Excel 导入 KPI 后登记快照重拍；只拒行 / 没有 KPI 落表的导入不登记', async () => {
  const calls = [];
  const orig = forecastSnapshotService.scheduleSnapshotRebuild;
  forecastSnapshotService.scheduleSnapshotRebuild = (reason) => { calls.push(reason); return true; };
  const before = await Kpi.count();
  try {
    const file = await writeXlsx([KPI_HEADER, ['拓展组', 'Q3', 2026, 'GMV', 300, 100, '万元']]);
    const res = fakeRes();
    await importController.importExcel({ file: { path: file }, user: { id: 1, name: '管理员', username: 'admin' }, deptFilter: null }, res);
    assert.equal(res.body && res.body.code, 0, res.body && res.body.message);
    assert.equal(await Kpi.count(), before + 1, 'KPI 应落表');
    assert.deepEqual(calls, ['kpi_import'], '导入建 KPI 后必须登记一次重拍（与 kpiController 四个入口同款）');

    // 只有被拒的行（负目标）：没有 KPI 写入 → 不登记
    const file2 = await writeXlsx([KPI_HEADER, ['拓展组', 'Q3', 2026, 'GMV', -1, 100, '万元']]);
    const res2 = fakeRes();
    await importController.importExcel({ file: { path: file2 }, user: { id: 1, name: '管理员', username: 'admin' }, deptFilter: null }, res2);
    assert.equal(res2.body.data.rowErrors.length, 1);
    assert.equal(calls.length, 1, '没有 KPI 落表就不该登记重拍');

    // 更新已有行同样登记（upsert 路径）
    const file3 = await writeXlsx([KPI_HEADER, ['拓展组', 'Q3', 2026, 'GMV', 300, 150, '万元']]);
    const res3 = fakeRes();
    await importController.importExcel({ file: { path: file3 }, user: { id: 1, name: '管理员', username: 'admin' }, deptFilter: null }, res3);
    assert.equal(res3.body.code, 0);
    assert.equal(await Kpi.count(), before + 1, 'upsert 不翻倍');
    assert.deepEqual(calls, ['kpi_import', 'kpi_import']);
  } finally {
    forecastSnapshotService.scheduleSnapshotRebuild = orig;
  }
});

/* =============================== L7 =============================== */

test('L7 预警检测抛错不掐掉哨兵与队列断档，三段各自外发', async () => {
  const origCheck = cpsAlertService.checkAlertsForDate;
  const origSentinel = cpsSentinelService.runSentinel;
  const origGap = cpsCohortForecastService.checkCohortGap;
  const gapCalls = [];
  cpsAlertService.checkAlertsForDate = async () => { throw new Error('alerts boom'); };
  cpsSentinelService.runSentinel = async () => { throw new Error('sentinel boom'); };
  cpsCohortForecastService.checkCohortGap = async (d) => { gapCalls.push(d); return null; };
  sentNotify.length = 0; adminNotes.length = 0;
  try {
    const r = await cpsCronService.runDailyCpsJob('2026-09-03');
    await new Promise((resolve) => setImmediate(resolve));   // 哨兵失败路径的兜底是 fire-and-forget，等一拍
    assert.deepEqual(gapCalls, ['2026-09-03'], '预警检测挂了，队列断档必须照跑（此前同一 try 里被连带掐掉）');
    assert.equal(r.alerts, null);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0], /alerts boom/);
    assert.ok(sentNotify.some((p) => p.title === 'CPS 每日检测失败' && /alerts boom/.test(p.body)), '预警检测失败要外发');
    assert.ok(sentNotify.some((p) => /哨兵执行失败/.test(p.title)), '哨兵失败照旧外发');
    // notifyTarget 桩没送出 POPO（popo:0）→ 两段各自走管理员兜底通道
    assert.ok(adminNotes.some((n) => n.code === 'cps_alert_check_failed' && /alerts boom/.test(n.detail)));
    assert.ok(adminNotes.some((n) => n.code === 'cps_sentinel_failed'));
  } finally {
    cpsAlertService.checkAlertsForDate = origCheck;
    cpsSentinelService.runSentinel = origSentinel;
    cpsCohortForecastService.checkCohortGap = origGap;
  }
});

test('L7 预警检测正常时不发「每日检测失败」，返回预警条数', async () => {
  const origCheck = cpsAlertService.checkAlertsForDate;
  const origSentinel = cpsSentinelService.runSentinel;
  const origGap = cpsCohortForecastService.checkCohortGap;
  cpsAlertService.checkAlertsForDate = async () => [{ id: 1 }, { id: 2 }];
  cpsSentinelService.runSentinel = async () => { throw new Error('sentinel boom'); };
  cpsCohortForecastService.checkCohortGap = async () => null;
  sentNotify.length = 0;
  try {
    const r = await cpsCronService.runDailyCpsJob('2026-09-03');
    assert.equal(r.alerts, 2);
    assert.deepEqual(r.errors, []);
    assert.ok(!sentNotify.some((p) => p.title === 'CPS 每日检测失败'));
  } finally {
    cpsAlertService.checkAlertsForDate = origCheck;
    cpsSentinelService.runSentinel = origSentinel;
    cpsCohortForecastService.checkCohortGap = origGap;
  }
});

/* =============================== L8 =============================== */

test('L8 五个 init 注册的 11 处 cron 都带 recoverMissedExecutions: true + Asia/Shanghai（动态核对）', async () => {
  const cron = require('node-cron');
  const origSchedule = cron.schedule;
  const captured = [];
  cron.schedule = (expr, fn, opts) => { captured.push({ expr, opts: opts || {} }); return { start() {}, stop() {} }; };
  // init 里的启动补偿 setTimeout（90s / 2–4 分钟）不能拖住测试进程：一律 unref
  const origSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => {
    const t = origSetTimeout(fn, ms, ...args);
    if (t && typeof t.unref === 'function') t.unref();
    return t;
  };
  try {
    cpsCronService.initCpsCron();
    require('../src/services/forecastCronService').initForecastCron();
    workReminderService.initWorkReminderCron();
    require('../src/services/cronService').initCronJobs();
    require('../src/services/proactiveCronService').initProactiveCron();
  } finally {
    cron.schedule = origSchedule;
    global.setTimeout = origSetTimeout;
  }
  // 2026-09-11 第九轮：工作日报新增 12:10/15:10 补发轮次 → 7 处
  // 2026-10 主动能力：周一 08:30 体检 / 09:20 商机巡查 / 周五 18:45 周度洞察 → 10 处
  // 2026-12-23 主动能力闭环提醒：周一 10:00 → 11 处
  assert.equal(captured.length, 11, `应注册 11 处 cron，实际 ${captured.length}: ${captured.map((c) => c.expr).join(' | ')}`);
  for (const c of captured) {
    assert.equal(c.opts.recoverMissedExecutions, true, `${c.expr} 缺 recoverMissedExecutions: true`);
    assert.equal(c.opts.timezone, 'Asia/Shanghai', `${c.expr} 缺 Asia/Shanghai`);
  }
  assert.deepEqual(
    captured.map((c) => c.expr).sort(),
    ['0 18 * * 5', '0 9 * * *', '0 9 * * 1', '10 12,15 * * *', '30 18 * * *', '30 3 * * *', '40 9 * * *',
      '30 8 * * 1', '20 9 * * 1', '0 10 * * 1', '45 18 * * 5'].sort(),
  );
  // initForecastCron 异步补种默认规则：等它跑完，免得在 sequelize.close 之后才落库
  await new Promise((resolve) => origSetTimeout(resolve, 100));
});

/* =============================== L9 =============================== */

test('L9 周报环比只比同一版本：换版当天标不可比，之后以新版首份快照为基准', async () => {
  const mk = (date, version, p50) => ForecastSnapshot.create({
    snapshot_date: date, scope_type: 'company', scope_id: 0, indicator: 'GMV', unit: '万元', year: 2026,
    p50_year: p50, model_version: version, horizons_json: '{}',
  });
  await mk('2026-08-31', 'v7', 10000);
  await mk('2026-09-07', 'v8', 9000);
  const d1 = await forecastDigestService.buildDigest('2026-09-07');
  const gmv = d1.indicators.find((i) => i.indicator === 'GMV');
  assert.ok(gmv, '周报应含 GMV');
  assert.equal(gmv.wow_incomparable, true, '9/7 当天就是 v8 第一份快照：没有同版本基准 → 不可比');
  assert.equal(gmv.wow_pct, null);

  // 换版之后有了同版本的快照：基准改用 v8 首份（9/3），不再失明一周
  await ForecastSnapshot.destroy({ where: { snapshot_date: '2026-09-07' } });
  await mk('2026-09-03', 'v8', 9500);
  await mk('2026-09-07', 'v8', 9025);
  const d2 = await forecastDigestService.buildDigest('2026-09-07');
  const gmv2 = d2.indicators.find((i) => i.indicator === 'GMV');
  assert.equal(gmv2.wow_incomparable, false);
  assert.equal(gmv2.wow_pct, -5);
  assert.equal(gmv2.wow_from, '2026-09-03', '正文要写明基准是模型更新日');
});
