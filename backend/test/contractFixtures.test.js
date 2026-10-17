/**
 * I-5 契约快照（2026-10-17）
 * ------------------------------------------------------------------
 * 在内存库里用**真实 controller / service** 构造典型数据，生成 iOS（以及以后 Web）解码测试用的
 * JSON 夹具：backend/test/contract-fixtures/*.json。
 *
 * 为什么要有它：iOS 的 DTO 都是手写的，后端改了单位或形状（比值 vs 百分数、null vs 0、删键），
 * iOS 只会「静默显示错数」——CPS 退款率少乘 100 就这样错了 4 个月（H2）。
 * 夹具由后端代码生成、iOS 测试读同一份文件做解码 + 显示断言，单位漂移在两边的 CI 里都会红。
 *
 * 规则：
 *   · 默认（CI）只**校验**：生成结果必须与已提交夹具逐字节一致，不一致即失败并提示重生成；
 *   · `UPDATE_CONTRACT_FIXTURES=1 NODE_ENV=test npm test` 才会写文件，且只写这个夹具目录；
 *   · 时间冻结在 2026-11-16 10:00（Asia/Shanghai），保证 Q4 进行中、Q1–Q3 已完结，输出可复现。
 *
 * notifications.json 里的 reason / critical / snoozed_until / archived_at / digest_count / digest_key
 * 由 notify 流在另一分支实现。当前分支后端还不返回这些键时，这里按契约补样例值并在夹具里写
 * `_pending_fields` 标明；集成后真实接口返回了这些键，补丁不再生效 → 夹具不一致 → 集成者重生成即可。
 */
process.env.TZ = 'Asia/Shanghai';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const FROZEN_NOW = new Date('2026-11-16T10:00:00+08:00');
mock.timers.enable({ apis: ['Date'], now: FROZEN_NOW });

const {
  sequelize, Department, User, Kpi, Project, ProjectUpdateLog, ActionItem, RiskRegister, AuditLog,
  CpsChannel, CpsProduct, CpsDailyMetric, AsoProduct, AsoKeyword, AsoDailyKeywordMetric, Notification,
} = require('../src/models');
const dashboardController = require('../src/controllers/dashboardController');
const projectController = require('../src/controllers/projectController');
const cpsController = require('../src/controllers/cpsController');
const asoController = require('../src/controllers/asoController');
const notificationController = require('../src/controllers/notificationController');

const FIXTURE_DIR = path.join(__dirname, 'contract-fixtures');
const UPDATE = process.env.UPDATE_CONTRACT_FIXTURES === '1';

// notify 流契约（见文件头）：当前后端还没有这些键时补的样例值
const PENDING_NOTIFICATION_FIELDS = ['reason', 'critical', 'snoozed_until', 'archived_at', 'digest_count', 'digest_key'];

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

/** 调 controller，返回与线上一致的 JSON 序列化结果（Sequelize 实例走 toJSON、Date 变 ISO 串） */
async function call(handler, req) {
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body && res.body.code, 0, JSON.stringify(res.body));
  return JSON.parse(JSON.stringify(res.body));
}

const adminReq = (user, extra = {}) => ({
  query: {}, params: {}, body: {},
  user: { id: user.id, name: user.name, username: user.username, role: 'admin', roleLevel: 0, dept_id: null },
  access: { role: 'admin', username: user.username, dataScopeType: 'all', userId: user.id },
  dataScope: { type: 'all', where: {}, userId: user.id },
  deptFilter: null,
  ...extra,
});

function fixturePath(name) { return path.join(FIXTURE_DIR, `${name}.json`); }

/** 校验（或在 UPDATE 模式下重写）一个夹具 */
function checkFixture(name, payload) {
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  const file = fixturePath(name);
  if (UPDATE) {
    fs.mkdirSync(FIXTURE_DIR, { recursive: true });
    fs.writeFileSync(file, text);
    return;
  }
  assert.ok(fs.existsSync(file),
    `契约夹具缺失：${path.relative(process.cwd(), file)}。请运行 UPDATE_CONTRACT_FIXTURES=1 NODE_ENV=test npm test 生成并提交。`);
  const committed = fs.readFileSync(file, 'utf8');
  if (committed !== text) {
    // 给出第一处差异，方便判断是「有意改契约」还是「意外漂移」
    const a = committed.split('\n'); const b = text.split('\n');
    let i = 0; while (i < Math.max(a.length, b.length) && a[i] === b[i]) i += 1;
    assert.fail([
      `契约夹具 ${name}.json 与后端当前输出不一致（第 ${i + 1} 行）：`,
      `  已提交：${a[i] === undefined ? '<EOF>' : a[i]}`,
      `  当前生成：${b[i] === undefined ? '<EOF>' : b[i]}`,
      '若这是有意的接口变更：UPDATE_CONTRACT_FIXTURES=1 NODE_ENV=test npm test 重生成，',
      '并同步检查 iOS GrowthAppTests/ContractFixtureTests 的解码与显示断言（单位、null、删键）。',
    ].join('\n'));
  }
}

let admin; let staff; let member; let tz; let yy; let mgmt;
let pMain; let pCarried; let pRisk; let pDone; let pOldDone;

test.before(async () => {
  await sequelize.sync({ force: true });
  const pw = 'x'.repeat(20);
  tz = await Department.create({ name: '拓展组', type: 'team' });
  yy = await Department.create({ name: '运营组', type: 'team' });
  mgmt = await Department.create({ name: '管理', type: 'manager' });
  admin = await User.create({ username: 'yuanbo', name: '袁博', role: 'admin', status: 'active', password_hash: pw });
  staff = await User.create({ username: 'zhang', name: '张三', role: 'dept_staff', dept_id: tz.id, status: 'active', password_hash: pw });
  member = await User.create({ username: 'su', name: '苏泽鸿', role: 'dept_staff', dept_id: yy.id, status: 'active', password_hash: pw });

  // ── KPI（2026）：GMV 正常推进；学习会员 GMV 本季未录入（待录入）；净利润（挂管理部门）全年已达标（已锁定）
  const kpi = (dept, name, q, target, actual, unit = '万元') => Kpi.create({ dept_id: dept.id, quarter: q, year: 2026, indicator_name: name, target, actual, unit });
  await kpi(tz, 'GMV', 'Q1', 1000, 980); await kpi(tz, 'GMV', 'Q2', 1100, 1150);
  await kpi(tz, 'GMV', 'Q3', 1200, 1180); await kpi(tz, 'GMV', 'Q4', 1300, 560);
  await kpi(yy, 'GMV', 'Q1', 800, 760); await kpi(yy, 'GMV', 'Q2', 850, 900);
  await kpi(yy, 'GMV', 'Q3', 900, 870); await kpi(yy, 'GMV', 'Q4', 950, 0);
  await kpi(yy, '学习会员GMV', 'Q1', 200, 190); await kpi(yy, '学习会员GMV', 'Q2', 200, 210);
  await kpi(yy, '学习会员GMV', 'Q3', 200, 205); await kpi(yy, '学习会员GMV', 'Q4', 220, 0);
  await kpi(mgmt, '净利润', 'Q1', 300, 280); await kpi(mgmt, '净利润', 'Q2', 300, 310);
  await kpi(mgmt, '净利润', 'Q3', 300, 290); await kpi(mgmt, '净利润', 'Q4', 320, 360);

  // ── 项目：本季进行中（带协作人）、往季承接（Q3 未完成）、本季风险、本季完成、往季已完成（不应出现）
  pMain = await Project.create({
    dept_id: tz.id, type: '增长', name: 'CPS投放精细化运营', owner_name: '张三', owner_user_id: staff.id,
    member_user_ids: `[${member.id}]`, status: '进行中', progress_pct: 45, priority: '高',
    quarter: 'Q4', year: 2026, due_date: '2026-12-20', goal: '新签提升 20%', weekly_progress: '[11/16] 渠道 A 上线',
  });
  pCarried = await Project.create({
    dept_id: yy.id, type: '运营优化', name: '会员续费召回', owner_name: '苏泽鸿', owner_user_id: member.id,
    status: '进行中', progress_pct: 70, priority: '中', quarter: 'Q3', year: 2026, due_date: '2026-11-30',
  });
  pRisk = await Project.create({
    dept_id: tz.id, type: '增长', name: 'ASO 关键词扩量', owner_name: '张三', owner_user_id: staff.id,
    status: '风险', progress_pct: 20, priority: '高', quarter: 'Q4', year: 2026, due_date: '2026-11-18',
    risk_desc: '素材审核延迟',
  });
  pDone = await Project.create({
    dept_id: yy.id, type: '运营优化', name: '私域社群分层', owner_name: '苏泽鸿', owner_user_id: member.id,
    status: '完成', progress_pct: 100, priority: '低', quarter: 'Q4', year: 2026, closed_at: new Date('2026-11-10T09:00:00+08:00'),
  });
  pOldDone = await Project.create({
    dept_id: tz.id, type: '增长', name: 'Q2 已完结项目', owner_name: '张三', status: '完成', progress_pct: 100,
    quarter: 'Q2', year: 2026, closed_at: new Date('2026-06-20T09:00:00+08:00'),
  });
  // 断更：风险项目 5 天前更新
  await sequelize.query('UPDATE projects SET updated_at = :t WHERE id = :id', {
    replacements: { t: '2026-11-11 10:00:00.000 +08:00', id: pRisk.id },
  });

  await ProjectUpdateLog.create({ project_id: pMain.id, update_date: '2026-11-16', progress_content: '[11/16] 渠道 A 上线', status: '进行中', progress_pct: 45, risk_desc: '', next_action: '扩到渠道 B', created_by: staff.id });
  await ProjectUpdateLog.create({ project_id: pMain.id, update_date: '2026-11-12', progress_content: '[11/12] 素材准备完成', status: '进行中', progress_pct: 30, risk_desc: '', next_action: '', created_by: staff.id });
  await ActionItem.create({ title: '渠道 B 合同签署', source_type: 'project', source_id: pMain.id, status: 'in_progress', priority: 'high', due_date: '2026-11-25', owner_name: '张三' });
  await RiskRegister.create({ title: '渠道 A 客诉上升', project_id: pMain.id, risk_level: 'medium', status: 'open', description: '近 7 日客诉率 1.8%' });

  // 今日变更：主项目今天已更新（今日更新队列据此判定「已更新」）
  await AuditLog.create({
    table_name: 'projects', record_id: pMain.id, action: 'update', operator_id: staff.id, operator_name: '张三',
    changed_fields: { progress_pct: { old: 30, new: 45 } }, created_at: new Date('2026-11-16T09:20:00+08:00'),
  });

  // ── CPS：两个渠道、一个产品；本季与本年数据 + 一条往年数据（证明 total 是全量）
  const ch1 = await CpsChannel.create({ code: 'ch_a', name: '渠道A', status: 'active' });
  const ch2 = await CpsChannel.create({ code: 'ch_b', name: '渠道B', status: 'active' });
  const prod = await CpsProduct.create({ code: 'p_399', name: '年卡399', unit_price: 399, status: 'active' });
  const cps = (date, ch, n) => CpsDailyMetric.create({
    stat_date: date, channel_id: ch.id, product_id: prod.id, unit_price: 399,
    new_sign_count: n.ns, renewal_count: n.rn, new_refund_count: n.nr, renewal_refund_count: n.rr,
    complaint_count: n.cp, actual_count: n.ns + n.rn - n.nr - n.rr, actual_amount: (n.ns + n.rn - n.nr - n.rr) * 399,
    effective_count: n.ns + n.rn, effective_amount: (n.ns + n.rn) * 399,
  });
  await cps('2025-12-20', ch1, { ns: 50, rn: 10, nr: 2, rr: 0, cp: 1 });
  await cps('2026-08-10', ch1, { ns: 40, rn: 20, nr: 3, rr: 1, cp: 1 });
  await cps('2026-11-14', ch1, { ns: 60, rn: 30, nr: 2, rr: 1, cp: 2 });
  await cps('2026-11-15', ch1, { ns: 55, rn: 25, nr: 1, rr: 1, cp: 1 });
  await cps('2026-11-15', ch2, { ns: 20, rn: 5, nr: 1, rr: 0, cp: 0 });

  // ── ASO：一个产品、四个词，最近两天有观测
  const app = await AsoProduct.create({ code: 'app_main', name: '主 App', status: 'active' });
  const words = [];
  for (const w of ['英语学习', '背单词', '口语练习', '四级']) {
    // eslint-disable-next-line no-await-in-loop
    words.push(await AsoKeyword.create({ product_id: app.id, keyword: w, status: 'active' }));
  }
  const aso = (word, date, rank) => AsoDailyKeywordMetric.create({
    product_id: app.id, keyword_id: word.id, stat_date: date, current_rank: rank,
    is_t1: rank === 1, is_t3: rank > 0 && rank <= 3, today_volume: 100, cost_amount: 0,
  });
  await aso(words[0], '2026-11-14', 2); await aso(words[1], '2026-11-14', 5);
  await aso(words[2], '2026-11-14', 12); await aso(words[3], '2026-11-14', 30);
  await aso(words[0], '2026-11-15', 1); await aso(words[1], '2026-11-15', 3);
  await aso(words[2], '2026-11-15', 9); await aso(words[3], '2026-11-15', 30);

  // ── 通知：项目风险（带 link 与告警键）、预测告警、已读的周报
  await Notification.create({
    user_id: admin.id, type: 'work_reminder', level: 'warning', title: '项目风险：ASO 关键词扩量',
    body: '进度 20%，落后时间进度', link: `/projects?focus=${pRisk.id}`,
    data_json: JSON.stringify({ mute_keys: [`project_risk:${pRisk.id}`] }),
    reason: 'owner',
  });
  await Notification.create({
    user_id: admin.id, type: 'forecast_alert', level: 'critical', title: '全年 GMV 达成概率跌破 40%',
    body: '较上周下降 12 个点', link: '/forecast', data_json: JSON.stringify({ mute_keys: ['forecast:GMV'] }),
    reason: 'threshold', critical: true, digest_key: 'forecast_alert:company', digest_count: 3,
  });
  await Notification.create({
    user_id: admin.id, type: 'digest', level: 'info', title: '本周经营周报已生成',
    body: null, link: '/weekly-reports', read_at: new Date('2026-11-16T08:00:00+08:00'),
    reason: 'digest',
  });
});

test.after(async () => { mock.timers.reset(); await sequelize.close(); });

test('契约快照：/dashboard（公司视角，2026 Q4）', async () => {
  const body = await call(dashboardController.getDashboard, adminReq(admin, { query: { mode: 'quarter', year: '2026', quarter: 'Q4' } }));
  assert.equal(body.data.selected_quarter, 'Q4');
  assert.equal(typeof body.data.kpi_cards.total_profit_rate, 'number');
  checkFixture('dashboard', body);
});

test('契约快照：/dashboard（部门视角没有净利润 → total_profit_rate 为 null）', async () => {
  const body = await call(dashboardController.getDashboard, adminReq(admin, {
    query: { mode: 'quarter', year: '2026', quarter: 'Q4' }, deptFilter: tz.id, dataScope: { type: 'department', where: { dept_id: tz.id } },
  }));
  assert.equal(body.data.kpi_cards.total_profit_rate, null, '部门不承担净利润时必须是 null，不是 0');
  assert.equal(body.data.kpi_cards.total_profit_status, 'none');
  checkFixture('dashboard-dept', body);
});

test('契约快照：/dashboard/forecast（v10：state/locked、current_quarter_state、p10/p90、basis.*）', async () => {
  const body = await call(dashboardController.getForecast, adminReq(admin, { body: { factors: {} } }));
  checkFixture('dashboard-forecast', body);
  const inds = body.data.indicators;
  assert.ok(inds.length > 0);
  const states = new Set(inds.flatMap((i) => (i.horizons || []).map((h) => h.state)));
  assert.ok(states.has('locked'), '夹具必须覆盖「已锁定」');
  assert.ok(inds.some((i) => i.achievement && i.achievement.current_quarter_state), '夹具必须覆盖「待录入/观测不足」');
  assert.ok(inds.every((i) => i.basis && 'stale_days' in i.basis && 'data_as_of' in i.basis && 'interval_source' in i.basis));
  assert.ok(inds.some((i) => (i.quarter_projection || []).some((q) => q.p10 != null && q.p90 != null)));
});

test('契约快照：/projects（当季 + 承接，管理优先级）与 /dashboard/today-changes', async () => {
  const body = await call(projectController.getProjects, adminReq(admin, { query: { quarter: 'Q4', year: '2026', sort: 'priority' } }));
  const names = body.data.map((p) => p.name);
  assert.ok(names.includes('会员续费召回'), '往季未完成项目要承接进来');
  assert.ok(!names.includes('Q2 已完结项目'), '往季已完成项目不能混进来（iOS 曾不带季度查询拿到全库）');
  assert.equal(body.data.find((p) => p.name === '会员续费召回').carried_over, true);
  assert.ok(body.data.find((p) => p.id === pMain.id).members.length === 1);
  checkFixture('projects', body);
  const changes = await call(dashboardController.getTodayChanges, adminReq(admin));
  assert.ok(changes.data.some((c) => c.table_name === 'projects' && c.record_id === pMain.id));
  checkFixture('today-changes', changes);
});

test('契约快照：/projects/:id/relations（动作项 / 风险 / 更新日志）', async () => {
  const body = await call(projectController.getProjectRelations, adminReq(admin, { params: { id: String(pMain.id) } }));
  assert.equal(body.data.update_logs.length, 2);
  assert.equal(body.data.counts.update_logs, 2);
  checkFixture('project-relations', body);
  void pCarried; void pDone; void pOldDone;
});

test('契约快照：/cps/dashboard（本季窗口；退款率/客诉率是比值）', async () => {
  const body = await call(cpsController.getDashboard, adminReq(admin, { query: { start_date: '2026-10-01', end_date: '2026-12-31' } }));
  const q = body.data.quarterly;
  assert.ok(q.refund_rate > 0 && q.refund_rate < 1, '比值（0–1），不是百分数');
  assert.ok(body.data.total.actual_count > body.data.yearly.actual_count, 'total 是历史全量');
  checkFixture('cps-dashboard', body);
});

test('契约快照：/aso/dashboard（到榜率是比值；v1.91 T1 字段）', async () => {
  const body = await call(asoController.getDashboard, adminReq(admin));
  const s = body.data.summary;
  assert.ok('t1_keywords' in s && 't1_rate' in s);
  assert.ok(s.t3_rate > 0 && s.t3_rate <= 1);
  checkFixture('aso-dashboard', body);
});

test('契约快照：/notifications（含 notify 流新增字段）', async () => {
  const body = await call(notificationController.getNotifications, adminReq(admin, { query: { limit: '50' } }));
  const items = body.data.items;
  assert.equal(items.length, 3);
  const pending = PENDING_NOTIFICATION_FIELDS.filter((k) => !items.every((i) => k in i));
  if (pending.length) {
    // 当前分支后端尚未实现 → 按 notify 流契约补样例值（见文件头）。字段一旦真实返回，这段不再生效。
    const sample = {
      [`/projects?focus=${pRisk.id}`]: { reason: 'owner', critical: false, digest_count: 1 },
      '/forecast': { reason: 'threshold', critical: true, digest_count: 3, digest_key: 'forecast_alert:GMV' },
      '/weekly-reports': { reason: 'digest', critical: false, digest_count: 1 },
    };
    for (const it of items) {
      const s = sample[it.link] || {};
      for (const k of pending) {
        if (k in it) continue;
        if (k === 'reason') it.reason = s.reason ?? null;
        else if (k === 'critical') it.critical = s.critical ?? false;
        else if (k === 'digest_count') it.digest_count = s.digest_count ?? 1;
        else if (k === 'digest_key') it.digest_key = s.digest_key ?? null;
        else it[k] = null;
      }
    }
    body._pending_fields = pending;
  }
  checkFixture('notifications', body);
});
