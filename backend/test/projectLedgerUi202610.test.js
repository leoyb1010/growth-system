/**
 * 2026-10 项目管理界面改版（Stream C）的后端增量 —— 只做加法、接口形状不变：
 *  ① GET /projects 每行多一个 days_since_update（与 /projects/stale 同一算法），供「更新于」列与「断更」视角使用；
 *  ② 月度重点：表单去掉「所属季度」后，create 缺 quarter 时由 month 推出；update 改月份未带季度时跟着推；
 *     显式传 quarter 的旧客户端（含 iOS）行为不变；
 *  ③ 月度重点列表带上关联项目的 id + 名称（「关联项目」列与详情回跳）。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';
process.env.AUDIT_MODE = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Department, Project, MonthlyTask } = require('../src/models');
const projectController = require('../src/controllers/projectController');
const monthly = require('../src/controllers/monthlyTaskController');

const mockRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
const admin = { user: { id: 1, name: '合成管理员', role: 'admin', roleLevel: 0 }, deptFilter: null, dataScope: { type: 'all', userId: 1 } };
const call = async (fn, req) => { const res = mockRes(); await fn({ query: {}, params: {}, body: {}, ...admin, ...req }, res); return res; };

test.before(async () => {
  await sequelize.sync({ force: true });
  await Department.bulkCreate([{ id: 1, name: '合成拓展组' }, { id: 2, name: '合成运营组' }]);
});
test.after(async () => { await sequelize.close(); });

test('① 项目列表带 days_since_update，口径与断更接口一致', async () => {
  const year = new Date().getFullYear();
  const q = `Q${Math.floor(new Date().getMonth() / 3) + 1}`;
  const fresh = await Project.create({ dept_id: 1, type: '其他', name: '合成新鲜', owner_name: '甲', quarter: q, year, status: '进行中' });
  const stale = await Project.create({ dept_id: 1, type: '其他', name: '合成断更', owner_name: '乙', quarter: q, year, status: '阻塞中' });
  const fiveDaysAgo = new Date(Date.now() - 5 * 86400000 - 3600000);
  await sequelize.query('UPDATE projects SET updated_at = ? WHERE id = ?', { replacements: [fiveDaysAgo.toISOString().replace('T', ' ').slice(0, 23), stale.id] });

  const res = await call(projectController.getProjects, { query: { quarter: q, year: String(year) } });
  assert.equal(res.body.code, 0, res.body.message);
  const byName = Object.fromEntries(res.body.data.map((p) => [p.name, p]));
  assert.equal(byName['合成新鲜'].days_since_update, 0);
  assert.equal(byName['合成断更'].days_since_update, 5);
  assert.equal(byName['合成断更'].status, '阻塞中', '阻塞中照常读出');

  const staleRes = await call(projectController.getStaleProjects, { query: { days: '3', quarter: q, year: String(year) } });
  const staleIds = staleRes.body.data.map((p) => p.id);
  assert.deepEqual(staleIds, [stale.id], '断更接口与 days_since_update>=3 同一批');
  assert.ok(fresh.id);
});

test('② 月度重点 create：缺 quarter 时由 month 推出；显式传值保持不变', async () => {
  const year = new Date().getFullYear();
  const a = await call(monthly.createMonthlyTask, { body: { dept_id: 1, month: `${year}-11`, task: '合成事项甲', owner_name: '甲', category: '合成' } });
  assert.equal(a.body.code, 0, a.body.message);
  assert.equal(a.body.data.quarter, 'Q4');
  const b = await call(monthly.createMonthlyTask, { body: { dept_id: 1, month: `${year}-02`, task: '合成事项乙', owner_name: '乙', category: '合成', quarter: 'Q1' } });
  assert.equal(b.body.data.quarter, 'Q1');
  const bad = await call(monthly.createMonthlyTask, { body: { dept_id: 1, month: '2026', task: '坏月份', owner_name: '乙', category: '合成' } });
  assert.notEqual(bad.body.code, 0);
  assert.match(bad.body.message, /YYYY-MM/);
  assert.equal(monthly.quarterOfMonth('2026-07'), 'Q3');
});

test('② 月度重点 update：改月份没带季度时季度跟着走；带了季度以调用方为准', async () => {
  const year = new Date().getFullYear();
  const t = await MonthlyTask.create({ dept_id: 1, month: `${year}-10`, quarter: 'Q4', task: '合成改月', owner_name: '甲', category: '合成' });
  const r1 = await call(monthly.updateMonthlyTask, { params: { id: t.id }, body: { month: `${year}-05`, updated_at: t.updated_at } });
  assert.equal(r1.body.code, 0, r1.body.message);
  assert.equal(r1.body.data.quarter, 'Q2');
  await t.reload();
  const r2 = await call(monthly.updateMonthlyTask, { params: { id: t.id }, body: { task: '只改事项', updated_at: t.updated_at } });
  assert.equal(r2.body.data.quarter, 'Q2', '没改月份就不动季度');
});

test('③ 月度重点列表带关联项目 id + 名称；无关联的行照常返回', async () => {
  const year = new Date().getFullYear();
  const p = await Project.create({ dept_id: 1, type: '其他', name: '合成源项目', owner_name: '甲', quarter: 'Q4', year, status: '进行中' });
  await MonthlyTask.create({ dept_id: 1, project_id: p.id, month: `${year}-12`, quarter: 'Q4', task: '合成关联', owner_name: '甲', category: '合成' });
  await MonthlyTask.create({ dept_id: 1, month: `${year}-12`, quarter: 'Q4', task: '合成无关联', owner_name: '甲', category: '合成' });
  const res = await call(monthly.getMonthlyTasks, { query: { month: `${year}-12` } });
  assert.equal(res.body.code, 0, res.body.message);
  const byTask = Object.fromEntries(res.body.data.map((x) => [x.task, x]));
  assert.deepEqual(byTask['合成关联'].Project, { id: p.id, name: '合成源项目' });
  assert.equal(byTask['合成无关联'].Project, null);
  assert.equal(typeof byTask['合成关联'].needs_followup, 'boolean', '原有派生字段保留');
});
