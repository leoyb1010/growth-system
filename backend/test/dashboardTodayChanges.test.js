/**
 * 主控台「今日变更」与临期天数（2026-09-04 L3 / L4）
 * ------------------------------------------------------------------
 * L3：今日变更此前先 limit 再按部门过滤 —— 别的部门当天改得多，本部门的变更被顶出前 N 条，
 *     部门用户看到的是「今天没人改」。锁死：过滤后再截断。
 * L4：due_soon 的 days_until 用 moment().diff 按 24 小时截断，下午看「明天到期」显示 0 天。
 *     锁死：按自然日算。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment');

const { sequelize, Department, Kpi, AuditLog } = require('../src/models');
const dash = require('../src/controllers/dashboardController');
const { filterChangesByDept, computeDaysUntil } = dash.__private;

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
  deptA = await Department.create({ name: '拓展组-今日变更' });
  deptB = await Department.create({ name: '运营组-今日变更' });
  const kA = await Kpi.create({ dept_id: deptA.id, quarter: 'Q3', year: 2026, indicator_name: 'GMV', target: 100, actual: 1 });
  const kB = await Kpi.create({ dept_id: deptB.id, quarter: 'Q3', year: 2026, indicator_name: 'GMV', target: 100, actual: 1 });
  const now = Date.now();
  // 别的部门最近 25 条（更新），本部门 3 条更早 —— 旧写法 limit:20 之后本部门一条都不剩
  for (let i = 0; i < 25; i++) {
    await AuditLog.create({ table_name: 'kpis', record_id: kB.id, action: 'update', operator_id: 2, operator_name: '乙', created_at: new Date(now - i * 1000) });
  }
  for (let i = 0; i < 3; i++) {
    await AuditLog.create({ table_name: 'kpis', record_id: kA.id, action: 'update', operator_id: 1, operator_name: '甲', created_at: new Date(now - (40 + i) * 1000) });
  }
});
test.after(async () => { await sequelize.close(); });

test('L3 过滤后再截断：本部门 3 条变更不会被别的部门的 25 条顶掉', async () => {
  const all = await AuditLog.findAll({ where: { table_name: 'kpis' }, order: [['created_at', 'DESC']] });
  assert.equal(all.length, 28);
  const mine = await filterChangesByDept(all, deptA.id);
  assert.equal(mine.length, 3);
  assert.ok(mine.every((c) => c.operator_name === '甲'));
  // 旧顺序（先截断 20 条再过滤）在同一批数据上得到 0 —— 这正是被修掉的 bug
  assert.equal((await filterChangesByDept(all.slice(0, 20), deptA.id)).length, 0);
  // 无部门范围原样返回
  assert.equal((await filterChangesByDept(all, null)).length, 28);
});

test('L3 GET /dashboard/today-changes 部门视角拿到本部门全部 3 条', async () => {
  const res = mockRes();
  await dash.getTodayChanges({ query: {}, deptFilter: deptA.id, user: { id: 1 } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.code, 0);
  assert.equal(res.body.data.length, 3);
  assert.ok(res.body.data.every((c) => c.table_name === 'kpis' && c.operator_name === '甲'));
});

test('L4 days_until 按自然日：下午看明天到期是 1 天，不是 0 天', () => {
  const now = moment('2026-09-04T17:30:00');
  assert.equal(computeDaysUntil('2026-09-05', now), 1);
  assert.equal(computeDaysUntil('2026-09-04', now), 0);
  assert.equal(computeDaysUntil('2026-09-03', now), -1);
  assert.equal(computeDaysUntil('2026-09-11', moment('2026-09-04T23:59:00')), 7);
});
