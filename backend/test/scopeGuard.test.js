/**
 * M2 全局范围守卫：warn 不改变结果与 SQL、enforce 抛错、systemBypass 放行、标记经展开仍有效。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const { sequelize, Department, Kpi, Project } = require('../src/models');
const scopeGuard = require('../src/utils/scopeGuard');
const { scopedWhere, markScoped, buildScopeWhere } = require('../src/utils/scopeWhere');
const systemController = require('../src/controllers/systemController');

const { setMode, reset } = scopeGuard._internal;
let dept;

test.before(async () => {
  await sequelize.sync({ force: true });
  dept = await Department.create({ name: '守卫组' });
  const other = await Department.create({ name: '守卫二组' });
  await Kpi.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, indicator_name: 'GMV', target: 1, actual: 1 });
  await Kpi.create({ dept_id: other.id, quarter: 'Q4', year: 2026, indicator_name: 'GMV', target: 2, actual: 2 });
});
test.after(async () => { setMode(null); await sequelize.close(); });

const deptScope = () => ({ type: 'department', deptId: dept.id, userId: 1 });

test('warn（默认）：裸查询照常返回、只计数；带标记的不计数；SQL 与不带标记完全一致', async () => {
  setMode(null);
  delete process.env.SCOPE_GUARD_MODE;
  reset();
  assert.equal(scopeGuard.mode(), 'warn');

  const sqls = [];
  const logging = (sql) => sqls.push(sql);
  const bare = await Kpi.findAll({ where: { dept_id: dept.id }, raw: true, logging });
  const marked = await Kpi.findAll({ where: scopedWhere('kpi', deptScope()), raw: true, logging });
  assert.deepEqual(marked, bare, 'warn 不改变结果');
  assert.equal(sqls[0], sqls[1], '范围标记不进 SQL');

  const snap = scopeGuard.snapshot();
  assert.equal(snap.total, 1);
  assert.equal(snap.models[0].model, 'Kpi');
  assert.equal(snap.models[0].count, 1);
  assert.ok(snap.models[0].frames[0].frame.includes('scopeGuard.test.js'), `首帧应指向调用方：${JSON.stringify(snap.models[0].frames)}`);

  // 展开 / Object.assign / count / findAndCountAll / Op.and 里的标记都认
  reset();
  await Kpi.findAll({ where: { ...scopedWhere('kpi', deptScope()), quarter: 'Q4' } });
  const w = { quarter: 'Q4' }; Object.assign(w, scopedWhere('kpi', deptScope()));
  await Kpi.count({ where: w });
  await Kpi.findAndCountAll({ where: { ...markScoped({ dept_id: dept.id }) } });
  await Kpi.findOne({ where: { [require('sequelize').Op.and]: [scopedWhere('kpi', deptScope()), { quarter: 'Q4' }] } });
  assert.equal(scopeGuard.snapshot().total, 0);
});

test('enforce：裸查询抛 SCOPE_GUARD；带标记 / systemBypass 放行；off 什么都不做', async () => {
  reset();
  setMode('enforce');
  try {
    await assert.rejects(() => Kpi.findAll({ where: { dept_id: dept.id } }), (e) => e.code === 'SCOPE_GUARD' && e.scopeError === true);
    await assert.rejects(() => Kpi.count({}), (e) => e.code === 'SCOPE_GUARD');
    assert.equal((await Kpi.findAll({ where: scopedWhere('kpi', deptScope()) })).length, 1);
    assert.equal((await Kpi.findAll({ systemBypass: '单测：系统级汇总' })).length, 2);
    await assert.rejects(() => Kpi.findAll({ systemBypass: true }), (e) => e.code === 'SCOPE_GUARD', '理由必须是字符串');
    // 守卫只挂在有数据范围的模型上
    assert.ok(Array.isArray(await Department.findAll()));
    const s = scopeGuard.snapshot();
    assert.equal(s.bypassed, 1);
    assert.equal(s.total, 3);
  } finally { setMode(null); }

  reset();
  setMode('off');
  try {
    await Kpi.findAll();
    assert.equal(scopeGuard.snapshot().total, 0);
  } finally { setMode(null); }
});

test('采样：模型总数精确，调用栈只在第 1 次与每 SAMPLE_EVERY 次采一次', async () => {
  reset();
  const n = scopeGuard._internal.SAMPLE_EVERY + 1;
  for (let i = 0; i < n; i++) await Project.count({}); // eslint-disable-line no-await-in-loop
  const m = scopeGuard.snapshot().models.find((x) => x.model === 'Project');
  assert.equal(m.count, n);
  assert.equal(m.frames.reduce((s, f) => s + f.sampled, 0), 2);
});

test('buildScopeWhere 本身仍是纯函数（不打标记，旧单测按形状比对不受影响）', () => {
  assert.deepStrictEqual(buildScopeWhere('kpi', deptScope()), { dept_id: dept.id });
  assert.equal(scopeGuard.hasScopeMark(buildScopeWhere('kpi', deptScope())), false);
  assert.equal(scopeGuard.hasScopeMark(scopedWhere('kpi', deptScope())), true);
});

test('GET /api/system/scope-guard：管理员只读，返回计数快照', async () => {
  const routes = fs.readFileSync(path.join(__dirname, '../src/routes/index.js'), 'utf8');
  assert.match(routes, /router\.get\('\/system\/scope-guard', \.\.\.auth, requireAdmin, systemController\.getScopeGuard\)/);
  reset();
  await Kpi.findAll();
  const res = { body: null, json(b) { this.body = b; return this; }, status() { return this; } };
  systemController.getScopeGuard({}, res);
  assert.equal(res.body.code, 0);
  assert.equal(res.body.data.mode, 'warn');
  assert.equal(res.body.data.total, 1);
  assert.equal(res.body.data.models[0].model, 'Kpi');
});
