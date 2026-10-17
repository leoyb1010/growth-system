/**
 * L10：重点工作导入的年份。旧代码一律用当年：1 月补录上年 Q4 的项目会落进新的一年（在按年过滤的视图里消失）。
 */
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.NODE_ENV = 'test';

const { sequelize, Department, Project } = require('../src/models');
const { _internal } = require('../src/controllers/importController');

test.before(() => sequelize.sync({ force: true }));
test.after(() => sequelize.close());

test('年份推算：1–3 月导入 Q4 → 上一年；其余按当年；有年份列优先', () => {
  const { projectImportYear, findYearColumn } = _internal;
  assert.deepEqual(projectImportYear('Q4', [], -1, '2027-01-08'), { year: 2026, source: 'inferred_prev_year' });
  assert.deepEqual(projectImportYear('Q4', [], -1, '2027-03-31'), { year: 2026, source: 'inferred_prev_year' });
  assert.deepEqual(projectImportYear('Q4', [], -1, '2027-04-01'), { year: 2027, source: 'current' });
  assert.deepEqual(projectImportYear('Q1', [], -1, '2027-01-08'), { year: 2027, source: 'current' });
  assert.deepEqual(projectImportYear('Q2', [], -1, '2027-01-08'), { year: 2027, source: 'current' }, '提前规划下季度仍记当年');
  assert.deepEqual(projectImportYear('Q4', [null, 2027], 1, '2027-01-08'), { year: 2027, source: 'column' }, '年份列优先');
  assert.deepEqual(projectImportYear('Q4', [null, ''], 1, '2027-01-08'), { year: 2026, source: 'inferred_prev_year' }, '年份列留空 → 回落推算');
  assert.equal(findYearColumn(['部门', '项目类型', '项目名称', '负责人', '目标', '进展', '进度', '状态', '风险', '截止', '季度', '年份']), 11);
  assert.equal(findYearColumn(['部门', '季度']), -1);
});

test('导入带年份列：按列落库并按该年判归档；非法年份拒绝该行', async () => {
  const dept = await Department.create({ name: '导入一组' });
  const headers = ['部门', '项目类型', '项目名称', '负责人', '目标', '进展', '进度', '状态', '风险', '截止', '季度', '年份'];
  const rows = [
    ['导入一组', '拓展', '上年四季度项目', '张三', '', '', 50, '进行中', '', null, 'Q4', 2026],
    ['导入一组', '拓展', '年份写错', '张三', '', '', 50, '进行中', '', null, 'Q4', '明年'],
  ];
  const results = { sheets: [], rowErrors: [] };
  const asked = [];
  const guard = async (module, quarter, year) => { asked.push([module, quarter, year]); return false; };
  await _internal.importProjects(rows, headers, { 导入一组: dept.id }, results, undefined, guard);
  const p = await Project.findOne({ where: { name: '上年四季度项目' }, raw: true });
  assert.equal(p.year, 2026);
  assert.equal(p.quarter, 'Q4');
  assert.deepEqual(asked, [['projects', 'Q4', 2026]], '归档判定与落库同一个年份');
  assert.equal(results.sheets[0].imported, 1);
  assert.equal(results.sheets[0].rejected, 1);
  assert.match(results.rowErrors[0].message, /年份必须在/);
});
