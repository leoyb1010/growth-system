/**
 * 审计 R4 P1-5：周报累计值/完成率/周增量必须同截止时点（week_end）。
 * 历史周重生成时，kpi_summary 的 actual 与完成率不能再取「生成时刻」的当前值。
 */
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.AUDIT_MODE = '1';
process.env.AI_LLM_BASE_URL = 'http://127.0.0.1:9';
delete process.env.AI_LLM_API_KEY;

const test = require('node:test');
const assert = require('node:assert/strict');
const { sequelize, Department, Kpi, AuditLog } = require('../src/models');
const svc = require('../src/services/weeklyReportService');

test.before(async () => { await sequelize.sync({ force: true }); });
test.after(async () => { await sequelize.close(); });

test('重生成历史周：累计值/完成率取周末回放值，周增量与之一致', async () => {
  const dept = await Department.create({ name: '合成组', type: 'team' });
  const kpi = await Kpi.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, indicator_name: 'GMV', target: 100, actual: 80, unit: '万元' });
  const log = (oldV, newV, at) => AuditLog.create({
    table_name: 'kpis', record_id: kpi.id, action: 'update',
    old_values: oldV, new_values: newV, operator_id: 1, operator_name: '测试', created_at: new Date(at),
  });
  await log({ actual: 50 }, { actual: 60 }, '2026-12-09T10:00:00+08:00');   // 周内：50 → 60
  await log({ actual: 60 }, { actual: 80 }, '2026-12-16T10:00:00+08:00');   // 周末之后：60 → 80（当前值）

  const report = await svc.generateWeeklyReportData(
    new Date('2026-12-07T00:00:00+08:00'),
    new Date('2026-12-13T23:59:59+08:00'),
    dept.id,
    false,
    {},
  );
  const row = report.kpi_summary.find((k) => k.indicator === 'GMV');
  assert.equal(row.actual, 60, '周末(12-13)累计值应为 60，而不是生成时刻的 80');
  assert.equal(row.completion_rate, 60);
  const gmv = report.kpi_dept_summary.departments.find((d) => d.dept_id === dept.id).gmv;
  assert.equal(gmv.actual, 60);
  assert.equal(gmv.wow_actual_delta, 10, '本周增量 = 周末 60 − 周初 50');
  // 上周快照（周初 50）：wow_rate_delta = 60% − 50% = 10
  assert.equal(gmv.wow_rate_delta, 10);
});
