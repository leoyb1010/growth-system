/**
 * 审计 R4 P0-2：通用 Excel 导出与回导必须自洽。
 *
 * 修复前（真实控制器 + 内存 SQLite 回放）：
 *  · KPI 导出多一列「完成率(%)」在「完成值」与「单位」之间，导入按固定列位把 61.50 写进 unit；
 *  · 业务线业绩表头含「指标」、季度成果表头含「项目」——被错路由到 KPI/项目导入后整表被拒，
 *    但 sheet 状态仍记 success；
 *  · 重点工作 / 月度工作 / 业务线业绩 / 季度成果 每次回导无条件 create，同一文件回导两次行数 1→2→3；
 *  · 导出里的「管理模式」列没有回写。
 *
 * 这里锁死：列头驱动映射、幂等回导、状态如实、管理模式回写、旧模板（无表头行/无新增列）仍可导入。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const ExcelJS = require('exceljs');

const M = require('../src/models');
const { sequelize, Department } = M;
const exportController = require('../src/controllers/exportController');
const importController = require('../src/controllers/importController');
const { _internal: imp } = importController;

function fakeRes() {
  const r = { statusCode: 200, body: null };
  r.status = (s) => { r.statusCode = s; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

const EXPORT_DIR = path.join(__dirname, '../uploads/exports');
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-r4-import-'));

function takeExport(res) {
  assert.equal(res.body?.code, 0, `导出失败: ${JSON.stringify(res.body)}`);
  const src = path.join(EXPORT_DIR, res.body.data.file_name);
  const dst = path.join(TMP_DIR, res.body.data.file_name);
  // CI 的 verify worktree 在外置盘，/tmp 在内置盘：跨设备 rename 会 EXDEV，改为复制后删除。
  fs.copyFileSync(src, dst);
  fs.unlinkSync(src);
  return dst;
}

const baseReq = (params) => ({
  query: {}, body: {}, params,
  user: { id: 1, name: '审计' },
  access: { userId: 1, permissions: ['export.data'], dataScopeType: 'all' },
  dataScope: { type: 'all' },
});

async function writeXlsx(sheetName, rows) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(sheetName);
  rows.forEach((r) => ws.addRow(r));
  const file = path.join(TMP_DIR, `${sheetName}-${Date.now()}-${Math.random().toString(36).slice(2)}.xlsx`);
  await wb.xlsx.writeFile(file);
  return file;
}

async function runImport(file) {
  const res = fakeRes();
  // importExcel 在 finally 里会删除上传文件，这里给一份副本，保证同一个文件可重复回导
  const copy = path.join(TMP_DIR, `upload-${Date.now()}-${Math.random().toString(36).slice(2)}.xlsx`);
  fs.copyFileSync(file, copy);
  await importController.importExcel({ ...baseReq({}), file: { path: copy } }, res);
  assert.equal(res.body?.code, 0, `导入失败: ${JSON.stringify(res.body)}`);
  return res.body.data;
}

function sheetStatus(data, sheet) {
  return data.sheets.find((x) => x.sheet === sheet);
}

test.before(async () => {
  await sequelize.sync({ force: true });
});

test.after(async () => {
  await sequelize.close();
  try { fs.rmSync(TMP_DIR, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

test('导出 → 回导 → 再回导：五张表内容保真、幂等、状态如实', async () => {
  const d = await Department.create({ name: '增长一组', type: 'team' });
  await M.Kpi.create({ dept_id: d.id, quarter: 'Q4', year: 2026, indicator_name: 'GMV', target: 200, actual: 123, unit: '万元' });
  await M.Project.create({
    dept_id: d.id, type: '运营', name: '词典拉新', owner_name: '张三', goal: 'g', weekly_progress: 'p',
    progress_pct: 40, status: '进行中', quarter: 'Q4', year: 2026, management_mode: 'delivery',
  });
  await M.Performance.create({
    dept_id: d.id, business_type: '词典', indicator: 'GMV', unit: '万元',
    q1_target: 10, q1_actual: 8, q2_target: 10, q2_actual: 9, q3_target: 10, q3_actual: 7, q4_target: 10, q4_actual: 6,
  });
  await M.MonthlyTask.create({
    dept_id: d.id, month: '2026-12', owner_name: '李四', category: '运营', task: '月度事项', goal: 'g',
    actual_result: 'a', output: 'o', completion_rate: 50, status: '进行中', quarter: 'Q4',
  });
  await M.Achievement.create({
    dept_id: d.id, quarter: 'Q4', year: 2026, owner_name: '王五', achievement_type: '产品', project_name: '季度成果项目',
    description: 'd', quantified_result: 'q', business_value: 'v', reusable_content: 'r', include_next_quarter: true,
    archive_owner: '王五', completed_at: '2026-12-01', priority: '高',
  });

  const before = {
    Kpi: await M.Kpi.count(), Project: await M.Project.count(), Performance: await M.Performance.count(),
    MonthlyTask: await M.MonthlyTask.count(), Achievement: await M.Achievement.count(),
  };

  const files = {};
  for (const mod of ['kpis', 'projects', 'performances', 'monthly-tasks', 'achievements']) {
    files[mod] = takeExport(await (async () => { const r = fakeRes(); await exportController.exportModule(baseReq({ module: mod }), r); return r; })());
  }

  // 首次回导：每张表都应是「更新」而不是新增或拒绝，状态 success
  for (const [mod, file] of Object.entries(files)) {
    const data = await runImport(file);
    const s = data.sheets.find((x) => x.sheet);
    assert.equal(s.status, 'success', `${mod}: ${JSON.stringify(data)}`);
    assert.equal(s.rejected, 0, `${mod} 不应拒行: ${JSON.stringify(data.rowErrors)}`);
    assert.equal(s.imported, 0, `${mod} 首次回导应全部命中已有行而不是新增`);
    assert.equal(data.rowErrors.length, 0, `${mod}: ${JSON.stringify(data.rowErrors)}`);
  }

  // 再次回导同一文件：仍然幂等
  for (const [mod, file] of Object.entries(files)) {
    const data = await runImport(file);
    const s = data.sheets.find((x) => x.sheet);
    assert.equal(s.status, 'success', `${mod} 二次回导: ${JSON.stringify(data)}`);
    assert.equal(s.imported, 0, `${mod} 二次回导不得新增行`);
  }

  assert.deepEqual({
    Kpi: await M.Kpi.count(), Project: await M.Project.count(), Performance: await M.Performance.count(),
    MonthlyTask: await M.MonthlyTask.count(), Achievement: await M.Achievement.count(),
  }, before, '回导两轮后各表行数不得增长（无重复行）');

  const k = await M.Kpi.findOne({ where: { indicator_name: 'GMV' }, raw: true });
  assert.equal(k.unit, '万元', 'KPI 单位必须落回「万元」，不能被「完成率 61.50」覆盖');
  assert.equal(Number(k.target), 200);
  assert.equal(Number(k.actual), 123);

  const p = await M.Project.findOne({ where: { name: '词典拉新' }, raw: true });
  assert.equal(p.management_mode, 'delivery', '管理模式列（一次性交付）必须回写');
  assert.equal(p.progress_pct, 40);
  assert.equal(p.due_date, null);

  const perf = await M.Performance.findOne({ raw: true });
  assert.equal(perf.indicator, 'GMV');
  assert.equal(perf.unit, '万元');
  assert.equal(Number(perf.q4_actual), 6);

  const mt = await M.MonthlyTask.findOne({ raw: true });
  assert.equal(mt.task, '月度事项');
  assert.equal(mt.completion_rate, 50);

  const ac = await M.Achievement.findOne({ raw: true });
  assert.equal(ac.project_name, '季度成果项目');
  assert.equal(ac.year, 2026);
  assert.equal(ac.completed_at, '2026-12-01');
  assert.ok(ac.include_next_quarter, '纳入下季计划「是」应回写为 true');
});

test('表头路由：业务线业绩/季度成果不再被「指标」「项目」误扣到别的模块；整表被拒时状态为 failed', async () => {
  const d = await Department.create({ name: '增长二组', type: 'team' });

  // 业务线业绩：sheet 名故意写成「Sheet1」，靠表头识别
  const perfFile = await writeXlsx('Sheet1', [
    ['部门', '业务类型', '指标', '单位', 'Q1目标', 'Q1完成', 'Q2目标', 'Q2完成', 'Q3目标', 'Q3完成', 'Q4目标', 'Q4完成'],
    ['增长二组', '词典', 'GMV', '万元', 10, 8, 10, 9, 10, 7, 10, 6],
  ]);
  const r1 = await runImport(perfFile);
  const s1 = r1.sheets.find((x) => x.sheet === 'Sheet1');
  assert.equal(s1.status, 'success', JSON.stringify(r1));
  assert.equal(s1.imported, 1);
  assert.equal(await M.Performance.count({ where: { dept_id: d.id } }), 1);

  // 季度成果：sheet 名「Sheet1」，表头含「项目/工作名称」——旧逻辑会路由到项目导入
  const achFile = await writeXlsx('Sheet2', [
    ['部门', '季度', '负责人', '成果类型', '项目/工作名称', '成果描述', '量化结果', '业务价值', '沉淀/可复用内容', '纳入下季计划', '沉淀负责人', '完成时间', '优先级'],
    ['增长二组', 'Q4', '王五', '产品', '季度成果项目', 'd', 'q', 'v', 'r', '是', '王五', '2026-12-01', '高'],
  ]);
  const r2 = await runImport(achFile);
  const s2 = r2.sheets.find((x) => x.sheet === 'Sheet2');
  assert.equal(s2.status, 'success', JSON.stringify(r2));
  assert.equal(s2.imported, 1);
  assert.equal(await M.Achievement.count({ where: { dept_id: d.id } }), 1);

  // 整表被拒（部门不存在）→ 状态必须是 failed，不能记 success
  const badFile = await writeXlsx('业务线业绩', [
    ['部门', '业务类型', '指标', '单位', 'Q1目标', 'Q1完成', 'Q2目标', 'Q2完成', 'Q3目标', 'Q3完成', 'Q4目标', 'Q4完成'],
    ['不存在的部门', '词典', 'GMV', '万元', 10, 8, 10, 9, 10, 7, 10, 6],
  ]);
  const r3 = await runImport(badFile);
  const s3 = r3.sheets.find((x) => x.sheet === '业务线业绩');
  assert.equal(s3.status, 'failed');
  assert.equal(s3.rejected, 1);
  assert.equal(r3.rowErrors.length, 1);
});

test('表头列缺失导致该 sheet 失败（错误明细可见），不会错位硬读', async () => {
  await Department.create({ name: '增长三组', type: 'team' });
  const file = await writeXlsx('核心指标', [
    ['部门', '季度', '年份', '指标名', '目标值'], // 缺「完成值」
    ['增长三组', 'Q4', 2026, 'GMV', 100],
  ]);
  const r = await runImport(file);
  assert.equal(r.sheets.length, 0);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].error, /缺少列/);
  const dept = await Department.findOne({ where: { name: '增长三组' }, raw: true });
  assert.equal(await M.Kpi.count({ where: { dept_id: dept.id } }), 0);
});

test('旧模板兼容：无「完成率」「年份」「管理模式」列的导出件仍可回导并更新已有行', async () => {
  const d = await Department.create({ name: '增长四组', type: 'team' });
  await M.Kpi.create({ dept_id: d.id, quarter: 'Q3', year: 2026, indicator_name: '新订单量', target: 10, actual: 4, unit: '万单' });

  const kpiFile = await writeXlsx('核心指标', [
    ['部门', '季度', '年份', '指标名', '目标值', '完成值', '单位'],
    ['增长四组', 'Q3', 2026, '新订单量', 10, 6, '万单'],
  ]);
  const r = await runImport(kpiFile);
  const s = sheetStatus(r, '核心指标');
  assert.equal(s.status, 'success', JSON.stringify(r));
  assert.equal(s.updated, 1);
  const k = await M.Kpi.findOne({ where: { dept_id: d.id, indicator_name: '新订单量' }, raw: true });
  assert.equal(Number(k.actual), 6);
  assert.equal(k.unit, '万单');

  // 旧版重点工作导出（无年份/管理模式列）：按季度推算年份，重复回导不新增
  const projFile = await writeXlsx('重点工作', [
    ['部门', '项目类型', '项目名称', '负责人', '工作目标', '本周进展', '进度', '状态', '风险与问题', '预计完成时间', '建立季度'],
    ['增长四组', '运营', '旧模板项目', '张三', 'g', 'p', 30, '进行中', '', null, 'Q4'],
  ]);
  const r2 = await runImport(projFile);
  const sp2 = sheetStatus(r2, '重点工作');
  assert.equal(sp2.status, 'success', JSON.stringify(r2));
  assert.equal(sp2.imported, 1, JSON.stringify(r2));
  const r3 = await runImport(projFile);
  const sp3 = sheetStatus(r3, '重点工作');
  assert.equal(sp3.status, 'success', JSON.stringify(r3));
  assert.equal(sp3.imported, 0, '重复回导不得再插一行');
  assert.equal(await M.Project.count({ where: { name: '旧模板项目' } }), 1);
});

test('A/B/C/D/E 老模板列位（无表头行调用）仍按旧列位解析', async () => {
  const d = await Department.create({ name: '增长五组', type: 'team' });
  const results = { sheets: [], errors: [], skipped: [], rowErrors: [] };
  await imp.importKpis([['增长五组', 'Q2', 2026, 'GMV', 100, 50, '万元']], [], { 增长五组: d.id }, results, undefined, []);
  const k = await M.Kpi.findOne({ where: { dept_id: d.id, indicator_name: 'GMV' }, raw: true });
  assert.equal(k.unit, '万元');
  assert.equal(Number(k.actual), 50);
});

test('列映射与值规范化的边界', () => {
  assert.equal(imp.normalizeDateOnly('2026-12-01'), '2026-12-01');
  assert.equal(imp.normalizeDateOnly('2026/12/1'), '2026-12-01');
  assert.equal(imp.normalizeDateOnly('2026-02-30'), null);
  assert.equal(imp.normalizeDateOnly(''), null);
  assert.equal(imp.parseManagementMode('持续运营'), 'continuous');
  assert.equal(imp.parseManagementMode('一次性交付'), 'delivery');
  assert.equal(imp.parseManagementMode(''), null);
  assert.equal(imp.parseManagementMode('乱写'), 'invalid');
  assert.equal(imp.detectImportModule('Sheet1', ['部门', '业务类型', '指标', '单位']), 'performances');
  assert.equal(imp.detectImportModule('Sheet1', ['部门', '季度', '负责人', '成果类型', '项目/工作名称']), 'achievements');
  assert.equal(imp.detectImportModule('季度成果', ['部门', '季度']), 'achievements');
  assert.equal(imp.detectImportModule('随便', ['foo']), null);
});
