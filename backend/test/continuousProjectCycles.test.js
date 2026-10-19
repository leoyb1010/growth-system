process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Department, User, Project, ProjectCycleGoal, ProjectUpdateLog, QuarterArchive, AuditLog } = require('../src/models');
const controller = require('../src/controllers/projectController');
const { projectManagement } = require('../src/utils/projectManagement');
const { normalizeGoal } = require('../src/services/projectCycleService');
let dept, user;
const now = new Date('2026-10-19T04:00:00Z');
const goal = (over = {}) => ({ year: 2026, quarter: 'Q4', metric_name: '有效渠道', target_value: 20, actual_value: 12, unit: '家', checkpoint_value: 10, checkpoint_date: '2026-10-19', ...over });
const res = () => ({ statusCode: 200, status(n) { this.statusCode = n; return this; }, json(value) { this.body = value; return this; } });
const req = body => ({ body, params: {}, query: {}, user: { id: user.id, name: user.name, role: 'super_admin', roleLevel: 0 }, dataScope: { type: 'all', userId: user.id } });
async function create(extra = {}) {
  const response = res();
  await controller.createProject(req({ dept_id: dept.id, type: '渠道合作', name: '渠道常态运营', owner_name: user.name, quarter: 'Q4', year: 2026, status: '进行中', ...extra }), response);
  assert.equal(response.body.code, 0, JSON.stringify(response.body));
  return response.body.data;
}
async function update(project, body, quick = true) {
  const response = res(), request = req({ ...body, updated_at: project.updated_at }); request.params.id = project.id;
  await controller[quick ? 'quickUpdateProject' : 'updateProject'](request, response); return response;
}
test.before(async () => {
  test.mock.timers.enable({ apis: ['Date'], now });
  await sequelize.sync({ force: true });
  dept = await Department.create({ name: '运营机制测试组' });
  user = await User.create({ username: 'cycles-admin', name: '测试负责人', role: 'super_admin', password_hash: 'synthetic', dept_id: dept.id });
});
test.beforeEach(async () => {
  await ProjectCycleGoal.destroy({ where: {} }); await ProjectUpdateLog.destroy({ where: {} });
  await AuditLog.destroy({ where: {} }); await QuarterArchive.destroy({ where: {} }); await Project.destroy({ where: {}, force: true });
});
test.after(async () => { test.mock.timers.reset(); await sequelize.close(); });

test('运营状态根据检查点和风险判断，时间增长或历史百分比都不能制造正常状态', () => {
  const p = { management_mode: 'continuous', progress_pct: 100, status: '进行中', year: 2026, quarter: 'Q3' };
  assert.equal(projectManagement(p, null, { now }).operating_status, '待评估');
  assert.equal(projectManagement(p, goal(), { now }).operating_status, '正常运营');
  assert.equal(projectManagement(p, goal({ actual_value: 8 }), { now }).operating_status, '需关注');
  assert.equal(projectManagement(p, goal({ checkpoint_date: '2026-10-23' }), { now }).operating_status, '待评估');
  assert.equal(projectManagement({ ...p, status: '阻塞中' }, goal({ actual_value: 25 }), { now }).operating_status, '阻塞中');
  assert.equal(projectManagement({ ...p, risk_desc: '历史问题已解除' }, goal(), { now }).operating_status, '正常运营');
  assert.equal(projectManagement(p, goal({ actual_value: 25 }), { now }).goal_attainment_pct, 125);
  assert.equal(projectManagement(p, goal({ year: 2025 }), { now }).goal_attainment_pct, null);
});
test('新运营目标和进展同事务保存，不把历史百分比转为业务实际', async () => {
  const p = await create({ progress_pct: 80, weekly_progress: '本周完成两家签约', cycle_goal: goal() });
  assert.equal(p.management_mode, 'continuous'); assert.equal(p.progress_pct, 0); assert.equal(p.goal_attainment_pct, 60);
  const log = await ProjectUpdateLog.findOne({ where: { project_id: p.id }, raw: true });
  assert.equal(JSON.parse(log.cycle_goal_snapshot).goal.actual_value, 12);
  assert.equal(await ProjectCycleGoal.count(), 1);
});
test('更新目标实际值、日志快照和乐观锁一致，旧日志保持不变', async () => {
  const p = await create({ cycle_goal: goal() });
  const oldLog = await ProjectUpdateLog.findOne({ raw: true });
  const response = await update(p, { progress_pct: 99, cycle_goal: { year: 2026, quarter: 'Q4', actual_value: 25 }, weekly_progress: '新增十三家', action_due_date: '2026-10-23' });
  assert.equal(response.body.code, 0, response.body.message); assert.equal(response.body.data.goal_attainment_pct, 125);
  assert.equal(response.body.data.progress_pct, 0); assert.equal(response.body.data.action_due_date, '2026-10-23');
  assert.deepEqual((await ProjectUpdateLog.findByPk(oldLog.id, { raw: true })), oldLog);
  const conflict = await update(p, { cycle_goal: { year: 2026, quarter: 'Q4', actual_value: 1 } });
  assert.equal(conflict.statusCode, 409); assert.equal(Number((await ProjectCycleGoal.findOne()).actual_value), 25);
});
test('跨季建立新目标保留项目身份、上季目标和全部历史日志', async () => {
  const p = await create({ cycle_goal: goal() });
  const response = await update(p, { cycle_goal: goal({ year: 2027, quarter: 'Q1', target_value: 18, actual_value: 1, checkpoint_value: 1, checkpoint_date: '2027-01-08' }) }, false);
  assert.equal(response.body.code, 0, response.body.message); assert.equal(await Project.count(), 1);
  assert.equal((await Project.findByPk(p.id)).quarter, 'Q4'); assert.equal(await ProjectCycleGoal.count(), 2);
  assert.equal(Number((await ProjectCycleGoal.findOne({ where: { year: 2026 } })).actual_value), 12);
  const response2 = res(), request = req({}); request.params.id = p.id; await controller.getProjectCycleGoals(request, response2);
  assert.deepEqual(response2.body.data.map(g => g.year), [2027, 2026]);
  const query = req({}); query.query = { year: 2027, quarter: 'Q1' }; const listed = res(); await controller.getProjects(query, listed);
  assert.equal(listed.body.data[0].goal_attainment_pct, 5.56);
});
test('目标非法或归档时整体回滚，已归档起始季不阻止运营项目在新季度继续', async () => {
  const p = await create(); const before = await Project.findByPk(p.id, { raw: true });
  const invalid = await update(p, { weekly_progress: '不应落库', cycle_goal: goal({ target_value: 0 }) });
  assert.equal(invalid.statusCode, 400); assert.equal(await ProjectUpdateLog.count(), 0); assert.equal(await ProjectCycleGoal.count(), 0);
  assert.deepEqual(await Project.findByPk(p.id, { raw: true }), before);
  await QuarterArchive.create({ module: 'projects', year: 2026, quarter: 'Q4', archived_by: user.id });
  const blocked = await update(p, { cycle_goal: goal() }); assert.equal(blocked.statusCode, 400);
  const next = await update(p, { cycle_goal: goal({ year: 2027, quarter: 'Q1', checkpoint_date: '2027-01-08' }) });
  assert.equal(next.body.code, 0, next.body.message);
});
test('周期历史沿用项目读权限，不能跨部门查询', async () => {
  const p = await create({ cycle_goal: goal() }); const response = res(), request = req({}); request.params.id = p.id; request.deptFilter = dept.id + 100;
  await controller.getProjectCycleGoals(request, response); assert.equal(response.statusCode, 403);
});
test('检查点日期、单位、数值严格校验，交付项目继续支持完成率', async () => {
  assert.throws(() => normalizeGoal(goal({ checkpoint_date: '2026-11-31' }), null, { year: 2026, quarter: 'Q4' }), /有效日期/);
  assert.throws(() => normalizeGoal(goal({ target_value: false }), null, { year: 2026, quarter: 'Q4' }), /有效数值/);
  assert.throws(() => normalizeGoal(goal({ checkpoint_value: null }), null, { year: 2026, quarter: 'Q4' }), /一起填写/);
  const delivery = await create({ management_mode: 'delivery', progress_pct: 40 });
  const changed = await update(delivery, { progress_pct: 55, weekly_progress: '完成核心功能' });
  assert.equal(changed.body.code, 0); assert.equal(changed.body.data.progress_pct, 55); assert.equal(await ProjectCycleGoal.count(), 0);
});

test('项目统计将检查点偏差计入需关注，并忽略运营项目历史终点', async () => {
  await create({ cycle_goal: goal({ actual_value: 3 }), due_date: '2026-10-21' });
  const response = res(), request = req({}); request.query = { year: 2026, quarter: 'Q4' };
  await controller.getProjectStats(request, response);
  assert.equal(response.body.code, 0); assert.equal(response.body.data.risk, 1);
  assert.equal(response.body.data.operating_counts['需关注'], 1); assert.equal(response.body.data.due_soon.length, 0);
});
