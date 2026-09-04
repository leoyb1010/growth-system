/**
 * 周报列表的部门视角截断（2026-09-04 L3 同款）
 * ------------------------------------------------------------------
 * GET /weekly-reports 此前先 limit:20 再按「本部门是否有数据」过滤：
 * 本部门没参与的周一多，列表就只剩几条甚至为空。锁死：部门视角先筛后截。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment');

const { sequelize, Department, WeeklyReport } = require('../src/models');
const { getReports } = require('../src/controllers/weeklyReportController');

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

let deptA; let deptB;

test.before(async () => {
  await sequelize.sync({ force: true });
  deptA = await Department.create({ name: '拓展组-列表' });
  deptB = await Department.create({ name: '运营组-列表' });
  // 最近 22 周只有运营组的数据，更早的 3 周才有拓展组
  for (let i = 0; i < 25; i++) {
    const weekEnd = moment('2026-09-06').subtract(i, 'weeks');
    const dept = i < 22 ? deptB : deptA;
    await WeeklyReport.create({
      week_start: weekEnd.clone().subtract(6, 'days').format('YYYY-MM-DD'),
      week_end: weekEnd.format('YYYY-MM-DD'),
      content_json: { project_progress: [{ dept_id: dept.id, dept_name: dept.name, name: `项目${i}` }] },
      generated_at: weekEnd.clone().add(1, 'day').toDate(),
    });
  }
});
test.after(async () => { await sequelize.close(); });

test('L3 部门视角：先按本部门筛再截断，拓展组能看到它那 3 周', async () => {
  const res = mockRes();
  await getReports({ deptFilter: deptA.id, user: { id: 1 }, query: {} }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.length, 3);
  assert.ok(res.body.data.every((r) => r.week_end <= '2026-04-05'));
});

test('L3 管理员视角仍是最近 20 份', async () => {
  const res = mockRes();
  await getReports({ deptFilter: null, user: { id: 1 }, query: {} }, res);
  assert.equal(res.body.data.length, 20);
  assert.equal(res.body.data[0].week_end, '2026-09-06');
});

test('L3 部门视角上限同样是 20 份（不会因为全量取回而无限返回）', async () => {
  const res = mockRes();
  await getReports({ deptFilter: deptB.id, user: { id: 2 }, query: {} }, res);
  assert.equal(res.body.data.length, 20);
});
