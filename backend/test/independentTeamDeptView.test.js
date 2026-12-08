process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sequelize, Department, Kpi } = require('../src/models');
const { getDashboard } = require('../src/controllers/dashboardController');
const { getQuarterGmvSummary } = require('../src/controllers/kpiController');
const { getDashboardTrend } = require('../src/services/dashboardTrendService');
const { _internal: wrInternal } = require('../src/services/weeklyReportService');
const { ROLE_PERMISSIONS, ROLE_COMPAT } = require('../src/middleware/auth');

function mockRes() {
  const res = { statusCode: 200, body: null };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

test('独立团队(dept_id=5)在公司总目标中严格剔除，在本人部门视角独立计算', async () => {
  await sequelize.sync({ force: true });
  await Department.bulkCreate([
    { id: 1, name: '拓展组', type: 'team', status: 'active' },
    { id: 2, name: '运营组', type: 'team', status: 'active' },
    { id: 3, name: '袁博', type: 'manager', status: 'active' },
    { id: 4, name: '广告组', type: 'team', status: 'active' },
    { id: 5, name: '新渠道拓展', type: 'team', status: 'active' },
  ]);

  await Kpi.bulkCreate([
    { dept_id: 1, year: 2026, quarter: 'Q4', indicator_name: 'GMV', target: 1891.25, actual: 1720.39, unit: '万元' },
    { dept_id: 2, year: 2026, quarter: 'Q4', indicator_name: 'GMV', target: 242.40, actual: 299.00, unit: '万元' },
    { dept_id: 5, year: 2026, quarter: 'Q4', indicator_name: 'GMV', target: 200, actual: 131.26, unit: '万元' },
    { dept_id: 5, year: 2026, quarter: 'Q4', indicator_name: '渠道开拓', target: 2, actual: 2, unit: '家' },
  ]);

  // 1) 公司视角：总目标只含 dept 1 + dept 2，绝不含 dept 5 的 200 万 / 131.26 万
  const resCompany = mockRes();
  await getDashboard({ query: { mode: 'quarter', year: '2026', quarter: 'Q4' }, deptFilter: null, user: { id: 5, role: 'admin', roleLevel: 0 }, dataScope: { type: 'all' } }, resCompany);
  assert.equal(resCompany.body.code, 0);
  const kcCompany = resCompany.body.data.kpi_cards;
  assert.equal(kcCompany.total_gmv_target, 2133.65);
  assert.equal(kcCompany.total_gmv_actual, 2019.39);
  const dept5CardInCompany = kcCompany.dept_cards.find((d) => d.dept_id === 5);
  assert.equal(dept5CardInCompany.gmv_in_total, false);

  // 2) 陈杰顺本人部门视角(dept_id=5)：首页大卡显示他自己的独立 GMV 目标与实际
  const resDept5 = mockRes();
  await getDashboard({ query: { mode: 'quarter', year: '2026', quarter: 'Q4' }, deptFilter: 5, user: { id: 17, role: 'dept_manager', roleLevel: 1, dept_id: 5 }, dataScope: { type: 'department', deptId: 5 } }, resDept5);
  assert.equal(resDept5.body.code, 0);
  const kcDept5 = resDept5.body.data.kpi_cards;
  assert.equal(kcDept5.total_gmv_target, 200);
  assert.equal(kcDept5.total_gmv_actual, 131.26);
  assert.equal(kcDept5.dept_cards.length, 1);
  assert.equal(kcDept5.dept_cards[0].gmv_in_total, true);

  // 3) 指标页四季度汇总：公司视角不含 5，部门视角含 5
  const qCompany = mockRes();
  await getQuarterGmvSummary({ query: { year: '2026' }, deptFilter: null }, qCompany);
  assert.equal(qCompany.body.data.find((q) => q.quarter === 'Q4').target, 2133.65);

  const qDept5 = mockRes();
  await getQuarterGmvSummary({ query: { year: '2026' }, deptFilter: 5 }, qDept5);
  assert.equal(qDept5.body.data.find((q) => q.quarter === 'Q4').target, 200);
  assert.equal(qDept5.body.data.find((q) => q.quarter === 'Q4').actual, 131.26);

  // 4) 首页走势：公司视角末点 2019.39，部门 5 视角末点 131.26
  const trendCompany = await getDashboardTrend({ weeks: 4, year: 2026, quarter: 'Q4', deptId: null, now: new Date('2026-12-08T09:00:00Z') });
  assert.equal(trendCompany.gmv[trendCompany.gmv.length - 1], 2019.39);
  const trendDept5 = await getDashboardTrend({ weeks: 4, year: 2026, quarter: 'Q4', deptId: 5, now: new Date('2026-12-08T09:00:00Z') });
  assert.equal(trendDept5.gmv[trendDept5.gmv.length - 1], 131.26);

  // 5) 周报汇总：公司视角剔除 5，部门视角独立计算 5
  const kpiSummaryAll = [
    { dept_id: 1, dept_name: '拓展组', indicator: 'GMV', target: 1891.25, actual: 1720.39, unit: '万元', completion_rate: 91 },
    { dept_id: 2, dept_name: '运营组', indicator: 'GMV', target: 242.40, actual: 299.00, unit: '万元', completion_rate: 123 },
    { dept_id: 5, dept_name: '新渠道拓展', indicator: 'GMV', target: 200, actual: 131.26, unit: '万元', completion_rate: 66 },
    { dept_id: 5, dept_name: '新渠道拓展', indicator: '渠道开拓', target: 2, actual: 2, unit: '家', completion_rate: 100 },
  ];
  const wrCompany = wrInternal.buildDeptKpiSummary(kpiSummaryAll, [], 75, { companyView: true });
  assert.equal(wrCompany.total_gmv.target, 2134);
  assert.equal(wrCompany.total_gmv.actual, 2019);

  const wrDept5 = wrInternal.buildDeptKpiSummary(kpiSummaryAll.filter((k) => k.dept_id === 5), [], 75, { companyView: false });
  assert.equal(wrDept5.total_gmv.target, 200);
  assert.equal(wrDept5.total_gmv.actual, 131);

  // 6) dept_manager 权限点核验
  const perms = ROLE_PERMISSIONS[ROLE_COMPAT.dept_manager];
  for (const p of ['project.create', 'project.update', 'kpi.create', 'kpi.update']) {
    assert.ok(perms.includes(p), `dept_manager 必须拥有 ${p}`);
  }
});
