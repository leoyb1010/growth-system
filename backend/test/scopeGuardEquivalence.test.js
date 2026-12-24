const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { sequelize, Department, User, Kpi, Project, MonthlyTask, CpsChannel, CpsProduct, CpsDailyMetric } = require('../src/models');
const scopeGuard = require('../src/utils/scopeGuard');
const dashboardController = require('../src/controllers/dashboardController');
const projectController = require('../src/controllers/projectController');
const monthlyTaskController = require('../src/controllers/monthlyTaskController');
const cpsController = require('../src/controllers/cpsController');

const { setMode, reset } = scopeGuard._internal;

const ALLOWED_BYPASS_FILES = new Set([
  // 2026-12-24：联网检索的出网防泄漏词表要读全库项目名 / 负责人 / 员工姓名 / 登录名。
  // 按调用人范围收窄会让「别的部门项目名 / 同事姓名」直接漏给外部检索服务，所以显式声明系统级只读。
  'backend/src/services/search/sensitiveTerms.js',
  // 2026-12-24：周度洞察由定时任务生成、管理员确认后才分发，生成阶段的聚合查询是系统级只读。
  'backend/src/services/weeklyInsightService.js',
  'backend/src/controllers/cpsWarRoomController.js',
  'backend/src/controllers/projectController.js',
  'backend/src/controllers/riskRegisterController.js',
  'backend/src/services/cpsCohortForecastService.js',
  'backend/src/services/cpsForecastService.js',
  'backend/src/services/cpsImportService.js',
  'backend/src/services/cpsInsightService.js',
  'backend/src/services/cpsRedlineService.js',
  'backend/src/services/cpsRetentionModel.js',
  'backend/src/services/cpsSentinelService.js',
  'backend/src/services/dashboardForecastService.js',
  'backend/src/services/forecastAccuracyService.js',
  'backend/src/services/kpiHistoryService.js',
  'backend/src/services/weeklyReportService.js',
  'backend/src/services/workReminderService.js',
  'backend/src/utils/gmvComposition.js',
  'backend/src/utils/scopeGuard.js',
]);

function walkJs(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkJs(full));
    else if (e.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function makeRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

let fixtures = {};

test.before(async () => {
  await sequelize.sync({ force: true });
  const d1 = await Department.create({ name: '增长一部' });
  const d2 = await Department.create({ name: '增长二部' });
  const admin = await User.create({ username: 'sg_admin', password_hash: 'hash_test_only', name: '管', role: 'admin', dept_id: d1.id });
  const mgr = await User.create({ username: 'sg_mgr', password_hash: 'hash_test_only', name: '经', role: 'dept_manager', dept_id: d1.id });
  const staff = await User.create({ username: 'sg_staff', password_hash: 'hash_test_only', name: '专', role: 'dept_staff', dept_id: d1.id });

  const now = new Date();
  const year = now.getFullYear();
  const quarter = `Q${Math.floor(now.getMonth() / 3) + 1}`;
  const month = `${year}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  await Kpi.create({ dept_id: d1.id, year, quarter, indicator_name: 'GMV', target: 100, actual: 60, unit: '万元' });
  await Kpi.create({ dept_id: d2.id, year, quarter, indicator_name: 'GMV', target: 200, actual: 90, unit: '万元' });
  await Project.create({ dept_id: d1.id, year, quarter, type: '渠道合作', name: '一部重点', owner_name: '专', owner_user_id: staff.id, creator_id: staff.id, status: '进行中', progress_pct: 40 });
  await Project.create({ dept_id: d1.id, year, quarter, type: '渠道合作', name: '一部他人', owner_name: '经', owner_user_id: mgr.id, creator_id: mgr.id, status: '风险', progress_pct: 20 });
  await Project.create({ dept_id: d2.id, year, quarter, type: '渠道合作', name: '二部重点', owner_name: '外', status: '进行中', progress_pct: 70 });
  await MonthlyTask.create({ dept_id: d1.id, year, month, quarter, category: '重点工作', task: '专员任务', owner_name: '专', creator_id: staff.id, status: '进行中' });
  await MonthlyTask.create({ dept_id: d2.id, year, month, quarter, category: '重点工作', task: '二部任务', owner_name: '外', status: '进行中' });

  const ch1 = await CpsChannel.create({ code: 'CH1', name: '渠道一', status: 'active' });
  const ch2 = await CpsChannel.create({ code: 'CH2', name: '渠道二', status: 'active' });
  const pr1 = await CpsProduct.create({ code: 'PR1', name: '产品一', unit_price: 99, status: 'active' });
  await CpsDailyMetric.create({ stat_date: `${month}-01`, channel_id: ch1.id, product_id: pr1.id, new_sign_count: 5, renewal_count: 2, actual_count: 7, actual_amount: 693, effective_count: 7, effective_amount: 693 });
  await CpsDailyMetric.create({ stat_date: `${month}-01`, channel_id: ch2.id, product_id: pr1.id, new_sign_count: 3, renewal_count: 1, actual_count: 4, actual_amount: 396, effective_count: 4, effective_amount: 396 });

  fixtures = { d1, d2, admin, mgr, staff, year, quarter, month, ch1, ch2 };
});

test.after(async () => {
  setMode(null);
  await sequelize.close();
});

test('systemBypass 静态白名单锁：只允许经审计的系统/内部文件声明，且理由非空', () => {
  const root = path.resolve(__dirname, '../..');
  const srcRoot = path.join(root, 'backend/src');
  const badFiles = [];
  const badReasons = [];
  for (const file of walkJs(srcRoot)) {
    const rel = path.relative(root, file).replace(/\\/g, '/');
    const txt = fs.readFileSync(file, 'utf8');
    if (!/\bsystemBypass\s*:/.test(txt)) continue;
    if (!ALLOWED_BYPASS_FILES.has(rel)) badFiles.push(rel);
    if (rel === 'backend/src/utils/scopeGuard.js') continue;
    for (const m of txt.matchAll(/systemBypass\s*:\s*(['"`])([^'"`]*)\1/g)) {
      if (m[2].trim().length < 4) badReasons.push(`${rel}: "${m[2]}"`);
    }
  }
  assert.deepEqual(badFiles, [], `未登记白名单的文件使用了 systemBypass: ${badFiles.join(', ')}`);
  assert.deepEqual(badReasons, [], `systemBypass 理由过短: ${badReasons.join(', ')}`);
});

function buildReq(roleKind) {
  const { d1, admin, mgr, staff, year, quarter, ch1 } = fixtures;
  if (roleKind === 'admin') {
    return {
      user: { id: admin.id, name: admin.name, username: admin.username, role: 'admin', roleLevel: 0, dept_id: d1.id },
      deptFilter: null,
      dataScope: { type: 'all', where: {} },
      access: { dataScopeType: 'all', userId: admin.id, permissions: ['dashboard.read', 'project.read', 'cps.read', 'cps.write', 'cps.admin'] },
      query: { mode: 'quarter', year: String(year), quarter },
      body: { year },
    };
  }
  if (roleKind === 'dept_manager') {
    return {
      user: { id: mgr.id, name: mgr.name, username: mgr.username, role: 'dept_manager', roleLevel: 1, dept_id: d1.id },
      deptFilter: d1.id,
      dataScope: { type: 'department', deptId: d1.id, where: { dept_id: d1.id } },
      access: { dataScopeType: 'department', deptId: d1.id, userId: mgr.id, permissions: ['dashboard.read', 'project.read', 'cps.read'] },
      query: { mode: 'quarter', year: String(year), quarter },
      body: { year },
    };
  }
  return {
    user: { id: staff.id, name: staff.name, username: staff.username, role: 'dept_staff', roleLevel: 2, dept_id: d1.id, cps_channel_id: ch1.id },
    deptFilter: d1.id,
    dataScope: { type: 'self', deptId: d1.id, userId: staff.id, where: { dept_id: d1.id } },
    access: { dataScopeType: 'self', deptId: d1.id, userId: staff.id, permissions: ['dashboard.read', 'project.read'] },
    query: { mode: 'quarter', year: String(year), quarter },
    body: { year },
  };
}

test('按角色快照等价性证明：off vs enforce 逐字节一致且无裸查询告警', async () => {
  const roles = ['admin', 'dept_manager', 'dept_staff'];

  async function runAllFor(roleKind) {
    const req1 = buildReq(roleKind);
    const rDash = makeRes(); await dashboardController.getDashboard(req1, rDash);
    const req2 = buildReq(roleKind);
    const rProj = makeRes(); await projectController.getProjects(req2, rProj);
    const req3 = buildReq(roleKind);
    const rMt = makeRes(); await monthlyTaskController.getMonthlyTasks(req3, rMt);
    const req4 = buildReq(roleKind);
    const rFc = makeRes(); await dashboardController.getForecast(req4, rFc);
    let rCps = null;
    if (roleKind !== 'dept_staff') {
      const req5 = buildReq(roleKind);
      req5.query = { start_date: `${fixtures.month}-01`, end_date: `${fixtures.month}-28` };
      rCps = makeRes(); await cpsController.getDashboard(req5, rCps);
    }
    assert.equal(rDash.body?.code, 0, `${roleKind} dash failed: ${JSON.stringify(rDash.body)}`);
    assert.equal(rProj.body?.code, 0, `${roleKind} proj failed: ${JSON.stringify(rProj.body)}`);
    assert.equal(rMt.body?.code, 0, `${roleKind} mt failed: ${JSON.stringify(rMt.body)}`);
    assert.equal(rFc.body?.code, 0, `${roleKind} fc failed: ${JSON.stringify(rFc.body)}`);
    if (rCps) assert.equal(rCps.body?.code, 0, `${roleKind} cps failed: ${JSON.stringify(rCps.body)}`);
    return {
      dash: rDash.body,
      proj: rProj.body,
      mt: rMt.body,
      fc: rFc.body,
      cps: rCps ? rCps.body : null,
    };
  }

  const offSnaps = {};
  setMode('off');
  for (const r of roles) offSnaps[r] = await runAllFor(r);

  const enforceSnaps = {};
  reset();
  setMode('enforce');
  try {
    for (const r of roles) enforceSnaps[r] = await runAllFor(r);
    assert.equal(scopeGuard.snapshot().total, 0, `enforce 下仍存在裸查询: ${JSON.stringify(scopeGuard.snapshot())}`);
  } finally {
    setMode(null);
  }

  for (const r of roles) {
    assert.equal(JSON.stringify(enforceSnaps[r]), JSON.stringify(offSnaps[r]), `${r} 响应与关闭守卫前不一致`);
  }
  assert.equal(enforceSnaps.admin.proj.data.length, 3);
  assert.equal(enforceSnaps.dept_manager.proj.data.length, 2);
  assert.equal(enforceSnaps.dept_staff.proj.data.length, 1);
  assert.equal(enforceSnaps.dept_staff.proj.data[0].name, '一部重点');
});

test('负向隔离测试：部门一用户绝不可读到部门二的项目、月度工作或 KPI', async () => {
  const reqMgr = buildReq('dept_manager');
  const rProj = makeRes(); await projectController.getProjects(reqMgr, rProj);
  assert.ok(!JSON.stringify(rProj.body).includes('二部重点'), '部门一经理不得看到二部项目');

  const rMt = makeRes(); await monthlyTaskController.getMonthlyTasks(buildReq('dept_manager'), rMt);
  assert.ok(!JSON.stringify(rMt.body).includes('二部任务'), '部门一经理不得看到二部月度任务');

  const rDash = makeRes(); await dashboardController.getDashboard(buildReq('dept_manager'), rDash);
  assert.equal(rDash.body.data.kpi_cards.total_gmv_actual, 60, '部门一 GMV 不得混入部门二的 90');
});
