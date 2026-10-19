const { projectManagement, projectProgressText } = require('./projectManagement');

// Report JSON is a snapshot: never enrich an old log with today's cycle actuals.
function projectReportFields(project, cycleGoal = project.cycle_goal, options = {}) {
  const plain = project.get ? project.get({ plain: true }) : project;
  const decorated = { ...plain, ...projectManagement(plain, cycleGoal, options) };
  return {
    management_mode: decorated.management_mode,
    goal_period: decorated.goal_period,
    cycle_goal: decorated.cycle_goal || null,
    goal_attainment_pct: decorated.goal_attainment_pct ?? null,
    operating_status: decorated.operating_status,
    operating_status_reason: decorated.operating_status_reason,
    progress_status: decorated.progress_status ?? null,
    severe_warning: !!decorated.severe_warning,
    project_progress_text: projectProgressText(decorated),
  };
}

function projectLogReportFields(project, log, options = {}) {
  const mode = log.management_mode || project.management_mode;
  let goal = null;
  try {
    goal = (typeof log.cycle_goal_snapshot === 'string' ? JSON.parse(log.cycle_goal_snapshot) : log.cycle_goal_snapshot) || null;
  } catch (_) { /* A malformed historical snapshot is unknown, never today's value. */ }
  const period = goal && goal.goal !== undefined ? { year: goal.year, quarter: goal.quarter } : options;
  if (goal && goal.goal !== undefined) goal = goal.goal;
  const snapshot = { ...project, cycle_goal: null, management_mode: mode, status: log.status || project.status,
    progress_pct: log.progress_pct ?? null, risk_desc: log.risk_desc || '', block_reason: log.block_reason || '',
    next_action: log.next_action || '', updated_at: log.update_date };
  const logTime = /^\d{4}-\d{2}-\d{2}$/.test(String(log.update_date || '')) ? new Date(`${log.update_date}T12:00:00+08:00`) : new Date();
  const fields = projectReportFields(snapshot, goal, { ...options, ...period, now: options.now || logTime });
  if (mode === 'continuous' && !log.cycle_goal_snapshot) {
    fields.project_progress_text = '历史口径，未记录周期目标（原百分比仅供追溯）';
    fields.operating_status = ['风险', '阻塞中'].includes(log.status) ? (log.status === '风险' ? '需关注' : '阻塞中') : '待评估';
    fields.operating_status_reason = '历史日志未记录周期目标快照';
    fields.progress_status = null;
  }
  return fields;
}

function comparableProjectMetric(snapshot, current) {
  if (!snapshot || !current) return null;
  if (snapshot.management_mode === 'continuous' || current.management_mode === 'continuous') {
    if (snapshot.management_mode !== 'continuous' || current.management_mode !== 'continuous') return null;
    const from = snapshot.cycle_goal, to = current.cycle_goal;
    if (!from || !to || Number(from.year) !== Number(to.year) || from.quarter !== to.quarter
      || from.metric_name !== to.metric_name || (from.unit || '') !== (to.unit || '')
      || !(Number(from.target_value) > 0) || Number(from.target_value) !== Number(to.target_value)
      || from.actual_value == null || to.actual_value == null
      || !Number.isFinite(Number(from.actual_value)) || !Number.isFinite(Number(to.actual_value))) return null;
    const pct = goal => Math.round(Number(goal.actual_value) / Number(goal.target_value) * 10000) / 100;
    return { label: `${from.year} ${from.quarter} ${from.metric_name}达成`, from: pct(from), to: pct(to), project: current.name };
  }
  return { label: '项目进度', from: snapshot.progress_pct ?? null, to: current.progress_pct ?? null, project: current.name };
}

module.exports = { projectReportFields, projectLogReportFields, comparableProjectMetric };
