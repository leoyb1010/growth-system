/**
 * 审计 R4 新发现 #1：周报「关键变化」对非 GMV 指标把完成率增量恒算成 0。
 *
 * 修复前：buildDeptKpiSummary 的 others 直接取 k.completion_rate；构造「上周快照」时只替换 actual，
 * completion_rate 仍是当期值 → wow_rate_delta 恒为 0 → 落后指标被写成「连续两周未动」。
 * 现在：others 的 rate 按 actual/target 现算（与 GMV 行同口径），上周快照按 prevActual/target 重算完成率。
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
const { _internal } = svc;

test.before(async () => {
  await sequelize.sync({ force: true });
});
test.after(async () => {
  await sequelize.close();
});

test('buildDeptKpiSummary：上周完成率按 actual/target 重算，40 vs 55 → wow_rate_delta = -15', () => {
  const cur = [{ dept_id: 1, dept_name: '合成组', indicator: '转化率', actual: 40, target: 100, completion_rate: 40, unit: '%', kpi_id: 1 }];
  // 与服务内「上周快照」构造同形：只换 actual，completion_rate 仍是当期值 40
  const prev = [{ ...cur[0], actual: 55 }];
  const summary = _internal.buildDeptKpiSummary(cur, prev, 90, { companyView: false });
  const o = summary.departments[0].others[0];
  assert.equal(o.rate, 40);
  assert.equal(o.wow_rate_delta, -15, '上周 55/100=55% → 本周 40/100=40%，增量应为 -15pct');
  assert.equal(o.wow_actual_delta, -15);
  assert.equal(o.status, 'behind');

  const changes = _internal.buildKeyChanges(summary, [], [], {}).map((c) => c.text).join(' | ');
  assert.match(changes, /转化率 完成率 40%/, changes);
  assert.doesNotMatch(changes, /连续两周未动/, `完成率明明降了 15pct，不能写成持平: ${changes}`);

  // 反例：两周完成率真的相同（40 vs 40）才写「连续两周未动」
  const flatSummary = _internal.buildDeptKpiSummary(cur, [{ ...cur[0], actual: 40 }], 90, { companyView: false });
  const flatOther = flatSummary.departments[0].others[0];
  assert.equal(flatOther.wow_rate_delta, 0);
  const flatTexts = _internal.buildKeyChanges(flatSummary, [], [], {}).map((c) => c.text).join(' | ');
  assert.match(flatTexts, /连续两周未动/);
});

test('buildDeptKpiSummary：反向指标（客诉率）同样按 actual/target 重算完成率', () => {
  const cur = [{ dept_id: 1, dept_name: '合成组', indicator: '客诉率', actual: 4, target: 5, completion_rate: 80, unit: '%' }];
  const prev = [{ ...cur[0], actual: 3 }];
  const summary = _internal.buildDeptKpiSummary(cur, prev, 90, { companyView: false });
  const o = summary.departments[0].others[0];
  assert.equal(o.rate, 80);
  assert.equal(prev[0].completion_rate, 80, '入参没改；是汇总层自己按 actual/target 算');
  // 反向：把 3 当本期、4 当上期 → 本期 60%、上期 80%，差 -20
  const reverseSummary = _internal.buildDeptKpiSummary(prev, cur, 90, { companyView: false });
  const p = reverseSummary.departments[0].others[0];
  assert.equal(p.rate, 60, '3/5=60%');
  assert.equal(p.wow_rate_delta, -20);
});

test('generateWeeklyReportData：上周 actual 来自审计日志回放，completion_rate 同步重算（40 vs 55 → -15）', async () => {
  const dept = await Department.create({ name: '合成组', type: 'team' });
  const kpi = await Kpi.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, indicator_name: '转化率', target: 100, actual: 40, unit: '%' });
  // 回放链：本周三把 actual 从 55 改成 40 → 周初（2026-12-07 00:00）时值为 55
  await AuditLog.create({
    table_name: 'kpis',
    record_id: kpi.id,
    action: 'update',
    old_values: { actual: 55, target: 100 },
    new_values: { actual: 40, target: 100 },
    operator_id: 1,
    operator_name: '测试',
    created_at: new Date('2026-12-09T10:00:00+08:00'),
  });

  const report = await svc.generateWeeklyReportData(
    new Date('2026-12-07T00:00:00+08:00'),
    new Date('2026-12-13T23:59:59+08:00'),
    dept.id,
    false,
    {},
  );
  const deptSummary = (report.kpi_dept_summary.departments || []).find((d) => d.dept_id === dept.id);
  const other = (deptSummary?.others || []).find((o) => o.indicator === '转化率');
  assert.ok(other, 'kpi_dept_summary 应包含 转化率');
  assert.equal(other.rate, 40);
  assert.equal(other.wow_rate_delta, -15, `wow_rate_delta 应为 -15，实际 ${other.wow_rate_delta}`);
  assert.equal(other.wow_actual_delta, -15);

  const texts = (report.key_changes || []).map((c) => c.text || c).join(' | ');
  assert.doesNotMatch(texts, /转化率.*连续两周未动/, texts);
});
