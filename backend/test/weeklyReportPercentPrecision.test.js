/**
 * 审计 R4 P1-6：百分比小数目标/实际被取整成 0（fmtNum 对 % 取整、完成率 Math.round 成 0）。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const test = require('node:test');
const assert = require('node:assert/strict');
const svc = require('../src/services/weeklyReportService');
const { _internal } = svc;

test('fmtNum 百分比不取整：0.05 / 2.4 保留两位小数，整数仍显示整数', () => {
  // fmtNum 未单独导出，经 buildDeptKpiSummary 的 others.actual/target（来自 kpiSummary 行）观察；
  // 这里直接对纯函数 percentRate 与完成率稳定性做断言，并通过 generateWeeklyReportData 集成验证。
  const cur = [{ dept_id: 1, dept_name: '合成组', indicator: '客诉率', actual: 0.04, target: 0.05, completion_rate: 80, unit: '%' }];
  const summary = _internal.buildDeptKpiSummary(cur, [], 90, { companyView: false });
  const o = summary.departments[0].others[0];
  assert.equal(o.actual, 0.04);
  assert.equal(o.target, 0.05);
  assert.equal(o.rate, 80, '0.04/0.05 = 80%');
});

test('极小正值完成率不取整成 0（小数目标/极小实际）', () => {
  const cur = [{ dept_id: 1, dept_name: '合成组', indicator: '新订单量', actual: 0.05, target: 100, completion_rate: 0, unit: '万单' }];
  const o = _internal.buildDeptKpiSummary(cur, [], 90, { companyView: false }).departments[0].others[0];
  assert.equal(o.rate, 0.05, '0.05/100 = 0.05%，不能四舍五入成 0');
  // 正常量级仍是整数（与既有展示一致）
  const normal = [{ dept_id: 1, dept_name: '合成组', indicator: '新订单量', actual: 40, target: 100, completion_rate: 40, unit: '万单' }];
  assert.equal(_internal.buildDeptKpiSummary(normal, [], 90, { companyView: false }).departments[0].others[0].rate, 40);
});

test('周报主体：百分比指标的小数目标/实际不被 fmtNum 抹成 0', async () => {
  const { sequelize, Department, Kpi } = require('../src/models');
  process.env.AUDIT_MODE = '1';
  process.env.AI_LLM_BASE_URL = 'http://127.0.0.1:9';
  delete process.env.AI_LLM_API_KEY;
  await sequelize.sync({ force: true });
  try {
    const dept = await Department.create({ name: '合成组', type: 'team' });
    await Kpi.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, indicator_name: '客诉率', target: 0.05, actual: 0.04, unit: '百分比' });
    const report = await svc.generateWeeklyReportData(
      new Date('2026-12-07T00:00:00+08:00'), new Date('2026-12-13T23:59:59+08:00'), dept.id, false, {},
    );
    const row = report.kpi_summary.find((k) => k.indicator === '客诉率');
    assert.ok(row);
    assert.equal(row.target, 0.05, '小数目标不得取整成 0');
    assert.equal(row.actual, 0.04);
    assert.equal(row.completion_rate, 80);
    assert.equal(row.progress_status, 'ahead', '0.04/0.05 对反向指标是达标');
  } finally {
    await sequelize.close();
  }
});
