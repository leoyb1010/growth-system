const { projectManagement, projectProgressText, managementPeriod } = require('./projectManagement');
const { formatDateInTimeZone } = require('./businessDate');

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

// A report period is authoritative. A planning edit may share today's update_date
// with the current cycle, so never infer result ownership from the log date alone.
function parseCycleSnapshot(log) {
  try {
    const raw = typeof log.cycle_goal_snapshot === 'string' ? JSON.parse(log.cycle_goal_snapshot) : log.cycle_goal_snapshot;
    if (!raw || typeof raw !== 'object') return null;
    const wrapped = Object.prototype.hasOwnProperty.call(raw, 'goal');
    const period = { year: Number(raw.year), quarter: raw.quarter };
    if (!Number.isInteger(period.year) || !/^Q[1-4]$/.test(period.quarter || '')) return null;
    const goal = wrapped ? raw.goal : raw;
    if (goal != null && (Number(goal.year) !== period.year || goal.quarter !== period.quarter
      || !Number.isFinite(Number(goal.target_value)) || Number(goal.target_value) <= 0
      || goal.actual_value == null || !Number.isFinite(Number(goal.actual_value)))) return null;
    return { ...period, goal: goal || null };
  } catch (_) { return null; }
}

// update_date owns the reporting date; created_at and id break ties deterministically.
// Backfilled older dates must not supersede a newer effective update_date.
function selectProjectCycleLog(logs, options = {}) {
  const period = managementPeriod(options);
  const cutoff = options.asOfDate || (options.now ? formatDateInTimeZone(options.now) : null);
  const timestamp = value => {
    if (value instanceof Date) return value.getTime();
    const parsed = Date.parse(String(value || '').replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T').replace(/ ([-+]\d{2}:\d{2})$/, '$1'));
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return [...(logs || [])].filter(log => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(log.update_date || ''))) return false;
    if (cutoff && String(log.update_date || '') > cutoff) return false;
    const snap = parseCycleSnapshot(log);
    return snap && snap.year === period.year && snap.quarter === period.quarter;
  }).sort((a, b) => String(b.update_date || '').localeCompare(String(a.update_date || ''))
    || timestamp(b.created_at) - timestamp(a.created_at)
    || (Number(b.id) || 0) - (Number(a.id) || 0))[0] || null;
}

function projectLogReportFields(project, log, options = {}) {
  const mode = log.management_mode || project.management_mode;
  const logTime = /^\d{4}-\d{2}-\d{2}$/.test(String(log.update_date || '')) ? new Date(`${log.update_date}T12:00:00+08:00`) : new Date();
  const period = managementPeriod({ ...options, now: options.now || logTime });
  const parsed = parseCycleSnapshot(log);
  const goal = parsed && parsed.year === period.year && parsed.quarter === period.quarter ? parsed.goal : null;
  const snapshot = { ...project, cycle_goal: null, management_mode: mode, status: log.status || project.status,
    progress_pct: log.progress_pct ?? null, risk_desc: log.risk_desc || '', block_reason: log.block_reason || '',
    next_action: log.next_action || '', updated_at: log.update_date };
  const fields = projectReportFields(snapshot, goal, { ...options, ...period, now: options.now || logTime });
  if (mode === 'continuous' && !goal) {
    fields.project_progress_text = !log.cycle_goal_snapshot ? '历史口径，未记录周期目标（原百分比仅供追溯）' : '未记录本期有效周期目标快照 · 待评估';
    if (fields.operating_status === '待评估') fields.operating_status_reason = '未记录本期有效周期目标快照';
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

module.exports = { projectReportFields, projectLogReportFields, selectProjectCycleLog, comparableProjectMetric };
