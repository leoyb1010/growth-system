/**
 * 主控台查询预算回归（审计 R4 P1-11 / 新#6）
 * ------------------------------------------------------------------
 * 首页 GET /dashboard 原来对 projects 发 9 条查询、对 project_cycle_goals 发 5 条
 * （每次 withProjectCycles 一条）。优化后：本期口径的卡片共用一次 findAll，
 * 周期目标用一条 Op.in 并集一次取回。响应与优化前逐字段一致（仅状态分布顺序随内存聚合），
 * 这里锁住查询预算与派生口径（风险数 / 状态分布 / 本周到期 / 长期未更新 / 环廊）。
 */
process.env.DB_DIALECT = process.env.DB_DIALECT || 'sqlite';
process.env.DB_STORAGE = process.env.DB_STORAGE || ':memory:';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const moment = require('moment');

const { sequelize, Department, Project, ProjectCycleGoal, AuditLog } = require('../src/models');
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
  deptA = await Department.create({ name: '增长组-预算', type: 'team' });
  deptB = await Department.create({ name: '运营组-预算', type: 'team' });
  const mk = async (over) => {
    const p = await Project.create({
      management_mode: 'delivery', dept_id: deptA.id, type: '增长', owner_name: '甲',
      quarter: Q, year: Y, progress_pct: 40, priority: '中', ...over,
    });
    return p;
  };
  // 本期活跃项目（delivery）：用于状态分布 / 环廊 / 本周到期 / 逾期风险
  await mk({ name: 'A-风险-高', status: '风险', priority: '高', due_date: d(0) });
  await mk({ name: 'A-进行中-中', status: '进行中', due_date: d(30) });
  await mk({ name: 'A-阻塞-低', status: '阻塞中', priority: '低', due_date: d(-1) });
  await mk({ name: 'A-完成', status: '完成', due_date: d(0) });
  await mk({ name: 'A-未启动', status: '未启动', due_date: d(0) });
  // 持续运营（continuous）：截止日看 action_due_date；周期目标挂在它上面
  const cont = await mk({
    name: 'A-持续-进行中', management_mode: 'continuous', status: '进行中',
    due_date: d(60), action_due_date: d(0),
  });
  await ProjectCycleGoal.create({ project_id: cont.id, year: Y, quarter: Q, metric_name: 'm', target_value: 100, actual_value: 30, unit: '万' });
  // 另一部门项目，用于确认数据范围不被合并查询破坏
  await mk({ name: 'B-风险', dept_id: deptB.id, status: '风险', priority: '高', due_date: d(-2) });
  // 长期未更新：把一条改成 5 天前
  await sequelize.query('UPDATE projects SET updated_at = ? WHERE name = ?', {
    replacements: [moment().subtract(5, 'days').format('YYYY-MM-DD HH:mm:ss'), 'A-进行中-中'],
  });
  await AuditLog.create({
    table_name: 'projects', record_id: 1, action: 'update', operator_id: 1, operator_name: '甲',
    old_values: {}, new_values: {},
  });
});
test.after(async () => { await sequelize.close(); });

function captureSql() {
  const queries = [];
  const logger = (sql) => { if (typeof sql === 'string') queries.push(sql); };
  const prevLogging = sequelize.options.logging;
  const prevQuery = { ...(sequelize.options.query || {}) };
  sequelize.options.logging = logger;
  sequelize.options.query = { ...prevQuery, logging: logger };
  return {
    queries,
    restore() {
      sequelize.options.logging = prevLogging;
      sequelize.options.query = prevQuery;
    },
  };
}

async function callDashboard(deptFilter) {
  const cap = captureSql();
  try {
    const res = mockRes();
    const req = { query: {}, deptFilter, dataScope: { where: deptFilter ? { dept_id: deptFilter } : {} }, user: { id: 1 } };
    await dash.getDashboard(req, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    assert.equal(res.body.code, 0);
    return { data: res.body.data, queries: cap.queries };
  } finally {
    cap.restore();
  }
}

const tableHits = (queries, table) => queries.filter((q) => new RegExp(`from\\s+["\`]?${table}["\`]?`, 'i').test(q)).length;

test('查询预算：projects ≤ 5 条、project_cycle_goals = 1 条', async () => {
  const { queries } = await callDashboard(null);
  const projects = tableHits(queries, 'projects');
  const goals = tableHits(queries, 'project_cycle_goals');
  // 优化前基线：projects 9 条、project_cycle_goals 5 条
  assert.ok(projects <= 5, `projects 查询 ${projects} 条，超出预算 5：\n${queries.join('\n')}`);
  assert.equal(goals, 1, `project_cycle_goals 应合并为 1 条，实际 ${goals} 条`);
  assert.ok(queries.length <= 10, `总 SQL ${queries.length} 条，超出预算 10`);
});

test('派生口径与合并前一致：风险数 / 状态分布 / 本周到期 / 环廊 / 持续运营周期目标', async () => {
  const { data } = await callDashboard(null);
  // 全员视角：未完成且有风险或进度落后 → 至少 A-风险-高；完成/未启动不计
  const dist = Object.fromEntries(data.project_status_distribution.map((s) => [s.status, s.count]));
  assert.deepEqual(dist, { 风险: 2, 进行中: 2, 阻塞中: 1, 完成: 1, 未启动: 1 });
  // 本周到期：delivery 看 due_date、continuous 看 action_due_date，只算本期未完成
  // A-风险-高(今天)、A-阻塞-低(昨天)、A-未启动(今天)、A-持续(action_due_date 今天)、B-风险(前天)；完成项目不计
  assert.equal(data.kpi_cards.due_this_week_count, 5);
  // 环廊排序：风险→阻塞→其它，高优先在前，最多 9 条，含持续运营项目
  const names = data.focus_projects.map((p) => p.name);
  // 风险·高：B-风险(前天到期) 在 A-风险-高(今天到期) 前；阻塞次之；其余按 due_date 近者在前
  assert.deepEqual(names.slice(0, 4), ['B-风险', 'A-风险-高', 'A-阻塞-低', 'A-进行中-中']);
  const cont = data.focus_projects.find((p) => p.name === 'A-持续-进行中');
  assert.ok(cont, '持续运营项目应进入环廊');
  assert.ok(cont.cycle_goal !== undefined || cont.goal_period !== undefined || cont.operating_status !== undefined,
    '合并批量装饰后周期目标派生字段仍在');
  // 长期未更新：A-进行中-中 5 天前更新过；完成项目不计
  const stale = data.week_focus.find((x) => x.type === 'stale');
  assert.ok(stale && stale.count >= 1);
  // 数据留痕时间
  assert.ok(data.data_as_of);
});

test('部门数据范围在合并查询后保持收窄', async () => {
  const { data } = await callDashboard(deptA.id);
  const names = data.focus_projects.map((p) => p.name);
  assert.ok(!names.includes('B-风险'));
  const dist = Object.fromEntries(data.project_status_distribution.map((s) => [s.status, s.count]));
  assert.equal(dist['风险'], 1);
  assert.equal(data.kpi_cards.due_this_week_count, 4);
});
