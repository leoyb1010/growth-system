/**
 * 主控台「重点项目档案」与「数据更新至」（2026-09-05 驾驶舱环廊式升级）
 * ------------------------------------------------------------------
 * 环廊的数据源不是 gantt_projects（那是"临期"），而是 focus_projects（"值得盯"）：
 *   · 只取活跃状态（风险 / 阻塞中 / 进行中 / 合作中），未启动与完成不进环廊；
 *   · 排序 风险 → 阻塞 → 其它，同档内 高 → 中 → 低，再按到期日近者优先，无到期日靠后；
 *   · 最多 9 条（设计稿槽位数）；
 *   · 部门范围沿用 deptFilter，部门账号看不到别的部门的项目；
 *   · 每条带 progress_status（前端着色唯一依据）与 updated_at（更新弹层的乐观锁令牌）。
 * data_as_of 取五张业务表最近一次留痕时间；没有留痕时是 null。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment');

const { sequelize, Department, Project, AuditLog } = require('../src/models');
const dash = require('../src/controllers/dashboardController');

function mockRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}
const now = moment();
const Q = `Q${now.quarter()}`;
const Y = now.year();
const d = (n) => now.clone().add(n, 'days').format('YYYY-MM-DD');

let deptA; let deptB;

test.before(async () => {
  await sequelize.sync({ force: true });
  deptA = await Department.create({ name: '拓展组-环廊', type: 'team' });
  deptB = await Department.create({ name: '运营组-环廊', type: 'team' });
  const mk = (over) => Project.create({
    management_mode: 'delivery', dept_id: deptA.id, type: '增长', owner_name: '甲', quarter: Q, year: Y, progress_pct: 50, ...over,
  });
  // 本部门 11 条活跃 + 1 未启动 + 1 完成；另一部门 1 条风险
  await mk({ name: 'P-进行中-中-远', status: '进行中', priority: '中', due_date: d(20) });
  await mk({ name: 'P-风险-中', status: '风险', priority: '中', due_date: d(9) });
  await mk({ name: 'P-进行中-高-无到期', status: '进行中', priority: '高', due_date: null });
  await mk({ name: 'P-阻塞-低', status: '阻塞中', priority: '低', due_date: d(3) });
  await mk({ name: 'P-风险-高', status: '风险', priority: '高', due_date: d(12) });
  await mk({ name: 'P-进行中-高-近', status: '进行中', priority: '高', due_date: d(2) });
  await mk({ name: 'P-合作中-中', status: '合作中', priority: '中', due_date: d(6) });
  await mk({ name: 'P-进行中-低-1', status: '进行中', priority: '低', due_date: d(30) });
  await mk({ name: 'P-进行中-低-2', status: '进行中', priority: '低', due_date: d(31) });
  await mk({ name: 'P-进行中-低-3', status: '进行中', priority: '低', due_date: d(32) });
  await mk({ name: 'P-进行中-低-4', status: '进行中', priority: '低', due_date: d(33) });
  await mk({ name: 'P-未启动', status: '未启动', priority: '高', due_date: d(1) });
  await mk({ name: 'P-完成', status: '完成', priority: '高', due_date: d(1) });
  await mk({ name: 'P-别的部门-风险', dept_id: deptB.id, status: '风险', priority: '高', due_date: d(1) });
});
test.after(async () => { await sequelize.close(); });

async function call(deptFilter) {
  const res = mockRes();
  await dash.getDashboard({ query: {}, deptFilter, dataScope: { where: deptFilter ? { dept_id: deptFilter } : {} }, user: { id: 1 } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.code, 0);
  return res.body.data;
}

test('focus_projects：风险→阻塞→其它，同档高优先在前、到期近者在前、无到期靠后，最多 9 条', async () => {
  const data = await call(null);
  const names = data.focus_projects.map((p) => p.name);
  assert.equal(names.length, 9);
  assert.deepEqual(names.slice(0, 6), [
    'P-别的部门-风险',   // 风险·高·+1 天（全范围视角看得到）
    'P-风险-高',         // 风险·高·+12
    'P-风险-中',         // 风险·中
    'P-阻塞-低',         // 阻塞
    'P-进行中-高-近',    // 其它·高·+2
    'P-进行中-高-无到期', // 其它·高·无到期靠后
  ]);
  assert.ok(!names.includes('P-未启动'), '未启动不进环廊');
  assert.ok(!names.includes('P-完成'), '完成不进环廊');
});

test('focus_projects：部门范围只见本部门；字段带 progress_status / updated_at / days_until', async () => {
  const data = await call(deptA.id);
  const list = data.focus_projects;
  assert.ok(list.length > 0);
  assert.ok(list.every((p) => p.dept_name === '拓展组-环廊'), '部门账号不能看到别的部门的项目');
  assert.ok(!list.some((p) => p.name === 'P-别的部门-风险'));
  const near = list.find((p) => p.name === 'P-进行中-高-近');
  assert.equal(near.days_until, 2);
  assert.ok(['ahead', 'on_track', 'behind'].includes(near.progress_status));
  assert.ok(near.updated_at, '更新弹层要靠 updated_at 判乐观锁冲突');
  assert.equal(near.type, '增长');
  assert.equal(near.priority, '高');
});

test('data_as_of：无留痕为 null，有留痕取最近一次业务表写入时间', async () => {
  let data = await call(null);
  assert.equal(data.data_as_of, null);
  const t1 = new Date(Date.now() - 60000);
  const t2 = new Date(Date.now() - 1000);
  await AuditLog.create({ table_name: 'projects', record_id: 1, action: 'update', operator_id: 1, operator_name: '甲', created_at: t1 });
  await AuditLog.create({ table_name: 'kpis', record_id: 1, action: 'update', operator_id: 1, operator_name: '甲', created_at: t2 });
  // 非业务表的留痕不算「数据更新」
  await AuditLog.create({ table_name: 'users', record_id: 1, action: 'update', operator_id: 1, operator_name: '甲', created_at: new Date() });
  data = await call(null);
  assert.equal(Math.floor(new Date(data.data_as_of).getTime() / 1000), Math.floor(t2.getTime() / 1000));
});
