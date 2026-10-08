process.env.DB_DIALECT = 'sqlite'; process.env.DB_STORAGE = ':memory:'; process.env.NODE_ENV = 'test'; process.env.AUDIT_MODE = '1';
const test = require('node:test'); const assert = require('node:assert/strict');
const { sequelize, Department, Kpi, Project, MonthlyTask, Achievement, Performance } = require('../src/models');
const dashboard = require('../src/controllers/dashboardController');
const { getDashboardTrend } = require('../src/services/dashboardTrendService');
const { resolveReportingPeriod } = require('../src/utils/reportingPeriod');
const response = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const request = query => ({ query, deptFilter: 1, user: { id: 1, name: '合成管理员', role: 'admin', roleLevel: 0 }, dataScope: { type: 'all', userId: 1, where: { dept_id: 1 } } });
async function call(fn, query, extra = {}) { const res = response(); await fn({ ...request(query), ...extra }, res); return res; }
test.before(async () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-08T04:00:00Z') });
  await sequelize.sync({ force: true });
  await Department.bulkCreate([{ id: 1, name: '合成甲', type: 'team' }, { id: 2, name: '合成乙', type: 'team' }]);
  for (const [year, quarter, actual] of [[2026,'Q3',333],[2026,'Q4',444],[2025,'Q3',222]]) {
    await Kpi.create({ dept_id: 1, indicator_name: 'GMV', year, quarter, actual, target: 1000 });
  }
  await Kpi.create({ dept_id: 2, indicator_name: 'GMV', year: 2026, quarter: 'Q3', actual: 9000, target: 10000 });
  for (const dept_id of [1,2]) await Project.create({ dept_id, name: '当前风险', owner_name: '合成负责人', type: '其他', quarter: 'Q4', year: 2026, status: '风险' });
  for (const year of [2025,2026]) {
    await MonthlyTask.create({ dept_id: 1, month: `${year}-10`, quarter: 'Q4', year, category: '合成', task: '合成月份', owner_name: '合成负责人' });
    await Achievement.create({ dept_id: 1, quarter: 'Q3', year, project_name: '合成成果', achievement_type: '其他', owner_name: '合成负责人' });
  }
  await Performance.create({ dept_id: 1, business_type: '合成', indicator: 'GMV', q3_actual: 333, q4_actual: 444 });
});
test.after(async () => { test.mock.timers.reset(); await sequelize.close(); });

test('dashboard defaults current, honors Q3/year/full-year and never mixes another department', async () => {
  for (const [query, expected, quarter, year] of [
    [{},444,'Q4',2026], [{quarter:'Q3',year:'2026'},333,'Q3',2026],
    [{quarter:'Q3',year:'2025'},222,'Q3',2025], [{mode:'year',year:'2026'},777,'Q4',2026],
    [{mode:'year',year:'2025'},222,'Q4',2025],
  ]) {
    const res = await call(dashboard.getDashboard, query);
    assert.equal(res.body.code, 0, res.body.message);
    assert.equal(res.body.data.kpi_cards.total_gmv_actual, expected);
    assert.equal(res.body.data.selected_quarter, quarter); assert.equal(res.body.data.selected_year, year);
    assert.equal(res.body.data.kpi_cards.risk_project_count, 1, 'operational risks remain current, not historical');
    assert.equal(res.body.data.operational_scope, 'current');
  }
});
test('empty period remains selected, including an empty current period', async () => {
  const res = await call(dashboard.getDashboard, { quarter:'Q2',year:'2026' });
  assert.equal(res.body.data.selected_quarter,'Q2'); assert.equal(res.body.data.has_period_data,false);
  assert.equal(res.body.data.quarter_fallback,false); assert.equal(res.body.data.kpi_cards.total_gmv_actual,0);
});
test('historical trend ends within selected period and final point reconciles late-entered records', async () => {
  for (const [year,quarter,mode,expected,end] of [[2026,'Q3','quarter',333,'2026-09-30'],[2025,'Q3','year',222,'2025-12-31']]) {
    const trend = await getDashboardTrend({year,quarter,mode,deptId:1});
    assert.equal(trend.gmv.at(-1),expected); assert.equal(trend.points.at(-1),end);
    assert.equal(trend.partial_last,false); assert.equal(trend.last_point_basis,'latest_recorded_period_value');
    assert.ok(trend.points.every(p => p.slice(0,4) === String(year)));
    if(mode==='quarter') assert.ok(trend.points.every(p => p >= '2026-07-01' && p <= end));
  }
});
test('trend HTTP controller propagates selected year and quarter; future series is empty', async () => {
  const res = await call(dashboard.getTrend,{year:'2025',quarter:'Q3'});
  assert.equal(res.body.data.year,2025); assert.equal(res.body.data.quarter,'Q3');
  assert.equal(res.body.data.gmv.at(-1),222);
  assert.deepEqual((await getDashboardTrend({year:2027,quarter:'Q1'})).points,[]);
});
test('invalid periods fail closed with 400', async () => {
  for(const query of [{year:'202x'},{year:'9999'},{quarter:'Q5'},{mode:'unknown'},{year:['2026']}]) {
    assert.throws(()=>resolveReportingPeriod(query), {status:400});
    assert.equal((await call(dashboard.getDashboard,query)).statusCode,400);
  }
});
test('monthly and achievement year-only filters work independently of quarter', async () => {
  const monthly=await call(require('../src/controllers/monthlyTaskController').getMonthlyTasks,{year:'2025'});
  assert.deepEqual(monthly.body.data.map(x=>x.month),['2025-10']);
  const achievements=await call(require('../src/controllers/achievementController').getAchievements,{year:'2025'});
  assert.deepEqual(achievements.body.data.map(x=>x.year),[2025]);
});
test('yearless performance table exports its four-quarter schema, rejecting unsupported year instead of SQL 500', async () => {
  const fn=require('../src/controllers/exportController').exportModule;
  const rejected=await call(fn,{year:'2025',quarter:'Q3'},{params:{module:'performances'}});
  assert.equal(rejected.statusCode,400); assert.match(rejected.body.message,/暂无年份维度/);
  const exported=await call(fn,{quarter:'Q3'},{params:{module:'performances'}});
  assert.equal(exported.body.code,0,exported.body.message); assert.equal(exported.body.data.record_count,1);
  require('fs').unlinkSync(require('path').join(__dirname,'../uploads/exports',exported.body.data.file_name));
  assert.equal((await call(require('../src/controllers/performanceController').getPerformances,{year:'2025'})).statusCode,400);
});
