process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';
process.env.AUDIT_MODE = '1';
process.env.AI_LLM_BASE_URL = 'http://127.0.0.1:9';
delete process.env.AI_LLM_API_KEY;
const test = require('node:test');
const assert = require('node:assert/strict');
const { projectReportFields, projectLogReportFields, selectProjectCycleLog } = require('../src/utils/projectReportSnapshot');
const { projectManagement } = require('../src/utils/projectManagement');
const { evaluateProjectRisk } = require('../src/ai/utils/riskRules');
const { computeDerivedSignals } = require('../src/ai/services/aiContextService');
const { buildReportData } = require('../src/services/reportDataAdapter');
const { renderTemplateStatic } = require('../src/services/reportScreenshotService');
const { formatDataSummary } = require('../src/ai/services/aiPromptBuilder');
const { mockTodayJudgment } = require('../src/ai/services/aiMockProvider');
const opts = { year: 2026, quarter: 'Q4', now: new Date('2026-10-19T04:00:00Z') };
const project = { id: 1, name: '渠道运营', management_mode: 'continuous', progress_pct: 99, status: '进行中', updated_at: opts.now.toISOString(), next_action: '推进合作' };
const goal = { year: 2026, quarter: 'Q4', metric_name: '有效渠道', target_value: 20, actual_value: 3, unit: '家', checkpoint_value: 5, checkpoint_date: '2026-10-18' };

test('历史日志无目标快照时明确未知，绝不借当前目标或断言正常', () => {
  const row = projectLogReportFields({ ...project, cycle_goal: goal }, { progress_pct: 90, status: '进行中', update_date: '2026-10-10' }, opts);
  assert.equal(row.cycle_goal, null);
  assert.equal(row.goal_attainment_pct, null);
  assert.equal(row.operating_status, '待评估');
  assert.equal(row.progress_status, null);
  assert.match(row.project_progress_text, /历史口径.*未记录周期目标/);
  assert.equal(project.progress_pct, 99);
});

test('日志按当时的目标和季度快照生成报告，不用后来实际值', () => {
  const snapshot = { year: 2026, quarter: 'Q3', goal: { ...goal, quarter: 'Q3', actual_value: 2, checkpoint_date: '2026-09-20' } };
  const row = projectLogReportFields({ ...project, cycle_goal: { ...goal, actual_value: 18 } }, { management_mode: 'continuous', cycle_goal_snapshot: JSON.stringify(snapshot), update_date: '2026-09-21', status: '进行中' }, { ...opts, quarter: 'Q3' });
  assert.equal(row.cycle_goal.actual_value, 2);
  assert.equal(row.goal_attainment_pct, 10);
  assert.match(row.project_progress_text, /2026 Q3.*2 \/ 20/);
  const invalid = projectLogReportFields(project, { management_mode: 'continuous', cycle_goal_snapshot: '{broken', status: '进行中' }, opts);
  assert.equal(invalid.goal_attainment_pct, null);
});

test('持续运营风险只看检查点、更新及行动期限，不按总体百分比或项目终点', async () => {
  const p = projectManagement({ ...project, progress_pct: 0, due_date: '2020-01-01' }, { ...goal, actual_value: 5 }, opts);
  const result = evaluateProjectRisk(p, { staleDays: 0, dueInDays: -200, progressRisk: 'behind', progressPct: 0, timeProgressPct: 80, operatingStatus: p.operating_status, textualRiskSignals: [] });
  assert.equal(result.riskLevel, 'low');
  assert.deepEqual(result.riskSources, []);
  const blocked = projectManagement(project, goal, opts);
  const behind = evaluateProjectRisk(blocked, { staleDays: 0, dueInDays: null, operatingStatus: blocked.operating_status });
  assert.equal(behind.riskSources[0].type, 'cycle_goal_behind');
  assert.doesNotMatch(behind.riskSources[0].desc, /时间进度/);
  const unknown = projectManagement(project, null, opts);
  const signals = await computeDerivedSignals({ projects: [unknown], kpis: [], updateLogs: [] }, {});
  assert.equal(signals.projectSignals[0].progressRisk, null);
  assert.ok(signals.projectSignals[0].riskSources.some(s => s.type === 'cycle_goal_unknown'));
  const mock = mockTodayJudgment({ pageData: { projects: [unknown] }, derivedSignals: { projectSignals: [], closureGaps: [] } });
  assert.match(mock.headline, /待评估/);
  const overdue = evaluateProjectRisk(p, { staleDays: 0, dueInDays: -999, actionDueInDays: -2 });
  assert.match(overdue.riskSources[0].desc, /下一步动作已逾期2天/);
});

test('新报告 PNG、AI 摘要显示目标实绩和运营状态，旧百分比不能当成果', () => {
  const p = { ...project, ...projectReportFields(project, goal, opts), weekly_progress: '新增渠道', dept_name: '拓展组' };
  const content = { week_end: '2026-10-19', project_progress: [p], next_week_key_work: [{ ...p, next_week_focus: '跟进试运营' }] };
  const data = buildReportData(content);
  assert.match(data.works[0].progress, /3 \/ 20.*15%/);
  assert.equal(data.works[0].stage, '需关注');
  const html = renderTemplateStatic(content);
  assert.match(html, /有效渠道/);
  assert.doesNotMatch(html, /99%|width:2026/);
  const summary = formatDataSummary({ pageData: { projects: [p] }, derivedSignals: {}, currentPage: 'projects' });
  assert.match(summary, /持续运营.*需关注.*3 \/ 20/);
  assert.doesNotMatch(summary, /99%/);
  const changes = require('../src/services/weeklyReportService')._internal.buildKeyChanges({ departments: [] }, [p], [], {});
  assert.ok(!changes.some(c => /进度达/.test(c.text)));
});

test('历史周报缺少新字段仍按原快照展示交付百分比', () => {
  const content = { project_progress: [{ id: 9, name: '历史交付', status: '进行中', progress_pct: 61, weekly_progress: '验收' }] };
  assert.equal(buildReportData(content).works[0].progress, '61%');
  assert.match(renderTemplateStatic(content), /61%/);
});

test('真实周报生成保留日志当时实绩，旧日志待评估，并保留KPI时间口径', async () => {
  const models = require('../src/models');
  const { sequelize, Department, Project, ProjectCycleGoal, ProjectUpdateLog, Kpi } = models;
  const llm = require('../src/ai/services/aiLLMProvider');
  const available = llm.isAvailable;
  llm.isAvailable = () => false;
  try {
    await sequelize.sync({ force: true });
    const dept = await Department.create({ name: '合成周报部门' });
    const create = name => Project.create({ name, dept_id: dept.id, type: '渠道合作', owner_name: '示例负责人', quarter: 'Q4', year: 2026, management_mode: 'continuous', status: '进行中', progress_pct: 99, weekly_progress: '本周合作进展', next_week_focus: '下周跟进' });
    const p = await create('带快照运营');
    const old = await create('历史无快照运营');
    const fallback = await create('无快照兜底运营');
    await sequelize.query("UPDATE projects SET updated_at = '2026-10-10 12:00:00' WHERE id = :id", { replacements: { id: fallback.id } });
    for (const item of [p, old, fallback]) await ProjectCycleGoal.create({ ...goal, project_id: item.id, actual_value: 18 });
    await ProjectUpdateLog.create({ project_id: p.id, update_date: '2026-10-10', progress_content: '当时进展', status: '进行中', progress_pct: 99, management_mode: 'continuous', cycle_goal_snapshot: JSON.stringify({ year: 2026, quarter: 'Q4', goal }) });
    await ProjectUpdateLog.create({ project_id: old.id, update_date: '2026-10-10', progress_content: '旧进展', status: '进行中', progress_pct: 99 });
    await Kpi.create({ dept_id: dept.id, quarter: 'Q4', year: 2026, indicator_name: 'GMV', unit: '万元', target: 100, actual: 1 });
    const report = await require('../src/services/weeklyReportService').generateWeeklyReportData(new Date('2026-10-05T00:00:00+08:00'), new Date('2026-10-11T23:59:59+08:00'), dept.id, false, {});
    const rows = new Map(report.project_progress.map(r => [r.id, r]));
    assert.equal(rows.get(p.id).cycle_goal.actual_value, 3);
    assert.equal(rows.get(old.id).cycle_goal, null);
    assert.match(rows.get(old.id).project_progress_text, /未记录本期周期目标快照/);
    assert.equal(rows.get(fallback.id).cycle_goal, null);
    assert.match(rows.get(fallback.id).project_progress_text, /截至周末/);
    assert.equal(report.kpi_summary[0].completion_rate, 1);
    assert.ok(report.kpi_summary_grouped.time_progress > 0);
    assert.equal(await ProjectUpdateLog.count(), 2);
    assert.equal((await ProjectCycleGoal.findOne({ where: { project_id: p.id } })).actual_value, 18);

    // Same date: a later next-quarter planning edit must not replace this quarter's result.
    const multi = await create('同日多季度运营');
    const planningOnly = await create('只有下季规划');
    await ProjectCycleGoal.create({ ...goal, project_id: planningOnly.id, actual_value: 18 });
    const futureGoal = { ...goal, year: 2027, quarter: 'Q1', target_value: 18, actual_value: 1, checkpoint_date: '2027-01-15' };
    const addLog = (item, date, snapshot, created) => ProjectUpdateLog.create({ project_id: item.id, update_date: date,
      progress_content: `进展 ${snapshot.year}${snapshot.quarter}`, status: '进行中', management_mode: 'continuous',
      cycle_goal_snapshot: JSON.stringify(snapshot), ...(created ? { created_at: new Date(created) } : {}) });
    await addLog(multi, '2026-10-19', { year: 2026, quarter: 'Q4', goal: { ...goal, actual_value: 23 } }, '2026-10-19T01:00:00Z');
    await addLog(multi, '2026-10-19', { year: 2027, quarter: 'Q1', goal: futureGoal }, '2026-10-19T02:00:00Z');
    // Later insert time with an older effective date is still older evidence.
    await addLog(multi, '2026-10-18', { year: 2026, quarter: 'Q4', goal: { ...goal, actual_value: 2 } }, '2026-10-20T01:00:00Z');
    await addLog(planningOnly, '2026-10-19', { year: 2027, quarter: 'Q1', goal: futureGoal });
    const service = require('../src/services/weeklyReportService');
    const current = await service.generateWeeklyReportData(new Date('2026-10-19T00:00:00+08:00'), new Date('2026-10-25T23:59:59+08:00'), dept.id, false, {});
    const currentRows = new Map(current.project_progress.map(r => [r.id, r]));
    assert.equal(currentRows.get(multi.id).cycle_goal.actual_value, 23);
    assert.equal(currentRows.get(multi.id).goal_attainment_pct, 115);
    assert.equal(currentRows.get(multi.id).goal_period.year, 2026);
    assert.equal(currentRows.get(multi.id).goal_period.quarter, 'Q4');
    assert.match(currentRows.get(multi.id).weekly_progress, /2027Q1/, 'planning remains an update, not current-cycle numerical evidence');
    assert.equal(currentRows.get(planningOnly.id).cycle_goal, null, 'even a current cycle table value cannot replace a missing historical snapshot');
    assert.equal(currentRows.get(planningOnly.id).operating_status, '待评估');
    // A new week spanning the year boundary uses the new quarter owned by week_end.
    await addLog(multi, '2026-12-31', { year: 2026, quarter: 'Q4', goal: { ...goal, actual_value: 25 } });
    await addLog(multi, '2027-01-01', { year: 2027, quarter: 'Q1', goal: futureGoal });
    const cross = await service.generateWeeklyReportData(new Date('2026-12-28T00:00:00+08:00'), new Date('2027-01-03T23:59:59+08:00'), dept.id, false, {});
    const crossRow = cross.project_progress.find(r => r.id === multi.id);
    assert.equal(crossRow.cycle_goal.actual_value, 1);
    assert.equal(crossRow.cycle_goal.quarter, 'Q1');
    assert.equal(crossRow.cycle_goal.year, 2027);
  } finally { llm.isAvailable = available; await sequelize.close(); }
});

test('闭环持续运营只比较同周期同指标同目标，跨季或旧百分比不可比', () => {
  const { comparableProjectMetric } = require('../src/utils/projectReportSnapshot');
  const from = { ...project, cycle_goal: goal };
  const to = { ...project, cycle_goal: { ...goal, actual_value: 8 } };
  const change = comparableProjectMetric(from, to);
  assert.equal(change.from, 15);
  assert.equal(change.to, 40);
  assert.match(change.label, /2026 Q4 有效渠道达成/);
  for (const altered of [{ quarter: 'Q1' }, { year: 2027 }, { metric_name: '注册用户' }, { target_value: 50 }, { unit: '人' }]) {
    assert.equal(comparableProjectMetric(from, { ...to, cycle_goal: { ...to.cycle_goal, ...altered } }), null);
  }
  assert.equal(comparableProjectMetric({ progress_pct: 50 }, to), null);
  assert.equal(comparableProjectMetric({ ...from, cycle_goal: null }, to), null);
  assert.equal(comparableProjectMetric({ progress_pct: 50 }, { progress_pct: 70, name: '交付' }).to, 70);
});

 test('周报总说明区分指标时间口径和运营检查点', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const template = fs.readFileSync(path.join(__dirname, '../src/templates/weekly-report.html'), 'utf8');
  assert.ok(!template.includes('全部完成率对比'));
  assert.ok(template.includes('运营项目按目标检查点评估'));
});


test('报告周期优先于wrapper，未来规划/周期冲突不可当本期实绩，日期与插入顺序分离', () => {
  const wrap = (id, update_date, year, quarter, actual, created_at = '') => ({ id, update_date, created_at, management_mode: 'continuous',
    cycle_goal_snapshot: JSON.stringify({ year, quarter, goal: { ...goal, year, quarter, actual_value: actual } }) });
  const q4 = wrap(1, '2026-10-19', 2026, 'Q4', 23, '2026-10-19T01:00:00Z');
  const future = wrap(2, '2026-10-19', 2027, 'Q1', 1, '2026-10-19T02:00:00Z');
  const older = wrap(3, '2026-10-18', 2026, 'Q4', 2, '2026-10-20T02:00:00Z');
  const afterCutoff = wrap(4, '2026-10-26', 2026, 'Q4', 30);
  const conflict = { ...future, id: 5, cycle_goal_snapshot: JSON.stringify({ year: 2026, quarter: 'Q4', goal: { ...goal, year: 2027, quarter: 'Q1' } }) };
  assert.equal(selectProjectCycleLog([older, future, afterCutoff, conflict, q4], opts).id, 1);
  assert.equal(selectProjectCycleLog([future, conflict], opts), null);
  assert.equal(projectLogReportFields(project, future, opts).cycle_goal, null);
  assert.equal(projectLogReportFields(project, conflict, opts).cycle_goal, null);
  const q4LaterId = { ...q4, id: 6 };
  assert.equal(selectProjectCycleLog([q4LaterId, q4], opts).id, 6, 'identical timestamps use id as stable tie breaker');
  const q3 = wrap(8, '2026-09-30', 2026, 'Q3', 5);
  const crossOptions = { year: 2026, quarter: 'Q4', now: new Date('2026-10-04T04:00:00Z') };
  assert.equal(projectLogReportFields(project, q3, crossOptions).cycle_goal, null, 'a cross-quarter week does not attribute last-quarter actuals to this quarter');
});
