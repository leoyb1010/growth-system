const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { _internal } = require('../src/controllers/kpiController');

test('年度指标只创建已填写目标的季度，完成留空按0', () => {
  const rows = _internal.normalizeAnnualRows({
    quarters: [
      { quarter: 'Q1', target: 100, actual: 20 },
      { quarter: 'Q2', target: '', actual: '' },
      { quarter: 'Q3', target: 300, actual: null },
      { quarter: 'Q4', target: undefined, actual: 9 },
    ],
  });
  assert.deepStrictEqual(rows, [
    { quarter: 'Q1', target: 100, actual: 20 },
    { quarter: 'Q3', target: 300, actual: 0 },
  ]);
});

test('年度指标拒绝全空、非法季度和负数', () => {
  assert.throws(() => _internal.normalizeAnnualRows({ quarters: [] }), /至少填写一个季度/);
  assert.throws(() => _internal.normalizeAnnualRows({ quarters: [{ quarter: 'Q5', target: 1 }] }), /季度无效/);
  assert.throws(() => _internal.normalizeAnnualRows({ quarters: [{ quarter: 'Q1', target: -1 }] }), /非负数字/);
});

test('年度指标前后端必须走单次 bulk endpoint + 服务端事务', () => {
  const root = path.resolve(__dirname, '../..');
  const front = fs.readFileSync(path.join(root, 'frontend/src/pages/KpiPage.js'), 'utf8');
  const back = fs.readFileSync(path.join(root, 'backend/src/controllers/kpiController.js'), 'utf8');
  const routes = fs.readFileSync(path.join(root, 'backend/src/routes/index.js'), 'utf8');
  const handler = back.slice(back.indexOf('async function createAnnualKpis'), back.indexOf('/**\n * 更新 KPI'));
  assert.match(front, /api\.post\('\/kpis\/annual'/);
  assert.doesNotMatch(front, /for \(let i = 0; i < 4; i\+\+\)[\s\S]{0,200}api\.post\('\/kpis'/);
  assert.match(routes, /post\('\/kpis\/annual'/);
  assert.match(handler, /sequelize\.transaction|writeTx\(/); // M3：写事务统一走 writeTx（IMMEDIATE）
  assert.match(handler, /await t\.commit\(\)/);
  assert.match(handler, /if \(!t\.finished\) await t\.rollback\(\)/);
});

test('指标页四季度卡必须走后端部门 GMV 汇总，禁止前端把全部 KPI 行相加', () => {
  const root = path.resolve(__dirname, '../..');
  const front = fs.readFileSync(path.join(root, 'frontend/src/pages/KpiPage.js'), 'utf8');
  const back = fs.readFileSync(path.join(root, 'backend/src/controllers/kpiController.js'), 'utf8');
  const routes = fs.readFileSync(path.join(root, 'backend/src/routes/index.js'), 'utf8');
  const effect = front.slice(front.indexOf('// 四季度部门 GMV'), front.indexOf('// 按部门和指标分组'));

  assert.match(front, /api\.get\('\/kpis\/quarter-gmv-summary'/);
  assert.doesNotMatch(effect, /rows\.reduce/);
  assert.match(routes, /get\('\/kpis\/quarter-gmv-summary'/);
  assert.match(back, /summarizeQuarterGmvRows\(rows/);
});

test('指标与帮助文案不得残留「拓展组 + 运营组」旧口径', () => {
  const root = path.resolve(__dirname, '../..');
  for (const file of ['frontend/src/components/ui/pageHelp.js', 'frontend/src/pages/DataEntryPage.js']) {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(src, /拓展组(?:\s*GMV)?\s*\+\s*运营组/);
  }
});
