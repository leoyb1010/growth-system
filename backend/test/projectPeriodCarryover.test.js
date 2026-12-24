process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';
process.env.AUDIT_MODE = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Department, User, Project, Achievement, MonthlyTask, QuarterArchive, Kpi } = require('../src/models');
let controller = require('../src/controllers/projectController');
if (process.env.PROJECT_PERIOD_BASELINE === '1') {
  const filename = require.resolve('../src/controllers/projectController');
  const m = new (require('module'))(filename, module);
  m.filename = filename; m.paths = module.paths;
  m._compile(require('child_process').execFileSync('git', ['show', 'HEAD:backend/src/controllers/projectController.js'], { encoding: 'utf8' }), filename);
  controller = m.exports;
}
const { inProjectPeriod } = require('../src/utils/projectPeriod');
let dept, other, user;
const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const req = (query = {}) => ({ query, user: { id: user.id, name: '本人', role: 'admin', roleLevel: 0 }, deptFilter: null, dataScope: { type: 'all', userId: user.id } });
const create = (extra = {}) => Project.create({ management_mode: 'delivery', dept_id: dept.id, name: '合成承接项目', type: '合作', owner_name: '本人', owner_user_id: user.id, creator_id: user.id, quarter: 'Q3', year: 2026, status: '进行中', ...extra });
async function list(query, request = req(query)) { const out = res(); await controller.getProjects(request, out); assert.equal(out.body.code, 0, out.body.message); return out.body.data; }
async function edit(p, body, quick = false) { const out = res(); await controller[quick ? 'quickUpdateProject' : 'updateProject']({ ...req(), params: { id: p.id }, body: { ...body, updated_at: p.updated_at } }, out); return out; }

test.before(async () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-08T04:00:00Z') });
  await sequelize.sync({ force: true });
  dept = await Department.create({ name: '合成部门甲' });
  other = await Department.create({ name: '合成部门乙' });
  user = await User.create({ username: 'carry-admin', name: '本人', password_hash: 'synthetic', role: 'admin', dept_id: dept.id });
});
test.after(async () => { test.mock.timers.reset(); await sequelize.close(); });
test.beforeEach(async () => {
  await QuarterArchive.destroy({ where: {}, force: true });
  await sequelize.query('DELETE FROM audit_logs');
  await Achievement.destroy({ where: {}, force: true });
  await MonthlyTask.destroy({ where: {}, force: true });
  await sequelize.query('DELETE FROM project_update_logs');
  await Project.destroy({ where: {}, force: true });
  await Kpi.destroy({ where: {}, force: true });
});

test('Q4 includes every unfinished earlier project once, never copies or reassigns it', async () => {
  const active = [];
  for (const status of ['未启动', '进行中', '合作中', '阻塞中', '风险']) active.push(await create({ status, name: status }));
  active.push(await create({ year: 2025, quarter: 'Q4', name: '跨年未结束' }));
  const current = await create({ quarter: 'Q4', status: '完成', name: '当季完成' });
  await create({ status: '完成', name: '旧季完成' });
  await create({ year: 2027, quarter: 'Q1', name: '未来项目' });
  const deleted = await create({ name: '已删除项目' }); await deleted.destroy();
  const before = await Project.count({ paranoid: false });
  for (let i = 0; i < 2; i++) {
    const rows = await list({ quarter: 'Q4', year: 2026 });
    assert.deepEqual(rows.map(p => p.id).sort((a,b) => a-b), [...active.map(p => p.id), current.id].sort((a,b) => a-b));
    for (const p of rows.filter(p => p.id !== current.id)) assert.equal(p.carried_over, true);
  }
  assert.equal(await Project.count({ paranoid: false }), before);
  assert.equal((await Project.findByPk(active[0].id)).quarter, 'Q3');
});

test('carryover remains ANDed with department, self, status and keyword scopes', async () => {
  const own = await create({ name: '匹配-本人', status: '风险' });
  await create({ name: '匹配-跨部门', dept_id: other.id, status: '风险' });
  await create({ name: '匹配-同事', owner_name: '同事', owner_user_id: null, creator_id: null, status: '风险' });
  await create({ name: '不同关键词', status: '风险' });
  await create({ name: '匹配-普通', status: '进行中' });
  const q = { quarter: 'Q4', year: 2026, search: '匹配', status: '风险' };
  const request = { ...req(q), deptFilter: dept.id, user: { id: user.id, name: '本人', roleLevel: 2, dept_id: dept.id }, dataScope: { type: 'self', userId: user.id } };
  assert.deepEqual((await list(q, request)).map(p => p.id), [own.id]);
});

test('closure keeps carried project in completion quarter, edits do not move closure, reopen clears it', async () => {
  const p = await create({ weekly_progress: '原始进展' });
  const result = await edit(p, { status: '完成' }, true);
  assert.equal(result.body.code, 0, result.body.message);
  await p.reload();
  const closed = p.closed_at.getTime();
  assert.equal(p.quarter, 'Q3');
  assert.equal(p.closed_by, user.id);
  assert.ok((await list({ quarter: 'Q4', year: 2026 })).some(x => x.id === p.id));
  const ach = await Achievement.findOne({ where: { project_id: p.id } });
  assert.equal(ach.quarter, 'Q4'); assert.equal(ach.year, 2026);
  assert.equal(ach.completed_at, '2026-10-08');
  assert.equal((await edit(p, { status: '完成', weekly_progress: '补充说明' })).body.code, 0);
  await p.reload(); assert.equal(p.closed_at.getTime(), closed);
  assert.equal(await Achievement.count({ where: { project_id: p.id } }), 1);
  assert.equal(await Project.count({ where: inProjectPeriod({}, 'Q1', 2027, new Date('2027-01-10')) }), 0);
  assert.equal((await edit(p, { status: '进行中' })).body.code, 0);
  await p.reload(); assert.equal(p.closed_at, null); assert.equal(p.closed_by, null);
  assert.equal(await Project.count({ where: inProjectPeriod({}, 'Q1', 2027, new Date('2027-01-10')) }), 1);
});

test('old completed records with no known closure are not guessed from last edit time', async () => {
  await create({ status: '完成', closed_at: null });
  assert.deepEqual(await list({ quarter: 'Q4', year: 2026 }), []);
});

test('cross-year completion uses actual year and monthly synchronization uses actual month quarter', async () => {
  const p = await create({ quarter: 'Q4', year: 2025 });
  const out = await edit(p, { status: '完成', weekly_progress: '本季度完成', sync_to_monthly: true });
  assert.equal(out.body.code, 0, out.body.message);
  const task = await MonthlyTask.findOne({ where: { project_id: p.id } });
  assert.equal(task.month, '2026-10'); assert.equal(task.quarter, 'Q4'); assert.equal(task.year, 2026);
  const ach = await Achievement.findOne({ where: { project_id: p.id } });
  assert.equal(ach.quarter, 'Q4'); assert.equal(ach.year, 2026);
  await p.reload(); assert.equal(p.year, 2025);
});

test('origin archive and destination archive remain enforced without partial completion writes', async () => {
  const p = await create();
  const archive = await QuarterArchive.create({ module: 'projects', quarter: 'Q3', year: 2026, archived_by: user.id });
  assert.ok((await list({ quarter: 'Q4', year: 2026 })).some(x => x.id === p.id));
  assert.notEqual((await edit(p, { status: '完成' })).body.code, 0);
  await p.reload(); assert.equal(p.status, '进行中');
  await archive.destroy();
  await QuarterArchive.create({ module: 'achievements', quarter: 'Q4', year: 2026, archived_by: user.id });
  assert.notEqual((await edit(p, { status: '完成' })).body.code, 0);
  await p.reload(); assert.equal(p.status, '进行中'); assert.equal(p.closed_at, null);
  assert.equal(await Achievement.count(), 0);
});

test('dashboard, weekly focus, reminders and AI context include carried projects without carrying KPI amounts', async () => {
  const p = await create({ status: '风险', due_date: '2026-10-07', updated_at: new Date('2026-09-28') });
  await create({ name: '其他部门', dept_id: other.id, status: '风险' });
  await Kpi.create({ dept_id: dept.id, indicator_name: 'GMV', quarter: 'Q3', year: 2026, target: 100, actual: 88 });
  const dash = require('../src/controllers/dashboardController');
  const request = { ...req({}), deptFilter: dept.id, dataScope: { type: 'department', where: { dept_id: dept.id } } };
  const out = res(); await dash.getDashboard(request, out);
  assert.equal(out.body.code, 0, out.body.message);
  assert.equal(out.body.data.effective_quarter, 'Q4');
  assert.equal(out.body.data.quarter_fallback, false);
  assert.equal(out.body.data.kpi_cards.total_gmv_actual, 0);
  assert.equal(out.body.data.kpi_cards.risk_project_count, 1);
  assert.ok(out.body.data.recent_projects.some(x => x.id === p.id));
  assert.ok(out.body.data.focus_projects.some(x => x.id === p.id));
  const week = res(); await dash.getWeekFocus(request, week);
  assert.ok(week.body.data.find(g => g.type === 'risk').items.some(x => x.id === p.id));
  const reminders = await require('../src/services/workReminderService').buildRemindersForUser({ ...user.toJSON(), role: 'dept_manager', dept_id: dept.id });
  assert.ok(JSON.stringify(reminders).includes('合成承接项目'));
  const ai = await require('../src/ai/services/aiContextService').fetchPageData('projects', {}, { id: user.id, name: '本人', role: 'dept_manager', deptId: dept.id, dataScopeType: 'department', permissions: ['project.read'] });
  assert.ok(ai.projects.some(x => x.id === p.id));
  assert.ok(ai.projects.every(x => x.dept_id === dept.id));
});

test('project list/stats/export use the same quarter and year set', async () => {
  await create(); await create({ status: '完成' }); await create({ year: 2027, quarter: 'Q1' });
  const request = req({ quarter: 'Q4', year: 2026 });
  const stats = res(); await controller.getProjectStats(request, stats);
  assert.equal(stats.body.data.total, 1);
  const out = res(); await require('../src/controllers/exportController').exportModule({ ...request, params: { module: 'projects' } }, out);
  assert.equal(out.body.code, 0, out.body.message); assert.equal(out.body.data.record_count, 1);
  require('fs').unlinkSync(require('path').join(__dirname, '../uploads/exports', out.body.data.file_name));
});

test('future quarter is not prepopulated; invalid period fails instead of widening the query', async () => {
  await create();
  assert.deepEqual(await list({ quarter: 'Q1', year: 2027 }), []);
  const out = res(); await controller.getProjects(req({ quarter: 'Q5', year: 2026 }), out);
  assert.equal(out.statusCode, 400);
});

test('new-project synchronization to an archived destination does not leave a partial project', async () => {
  await QuarterArchive.create({ module: 'monthly_tasks', quarter: 'Q4', year: 2026, archived_by: user.id });
  const out = res();
  await controller.createProject({ ...req(), body: { dept_id: dept.id, type: '合作', owner_name: '本人', name: '不能部分保存', quarter: 'Q4', year: 2026, goal: '合成目标', sync_to_monthly: true } }, out);
  assert.equal(out.statusCode, 400);
  assert.equal(await Project.count(), 0); assert.equal(await MonthlyTask.count(), 0);
});
