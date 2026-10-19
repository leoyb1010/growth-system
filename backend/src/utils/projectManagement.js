const { getProjectTimeProgress, getQuarterTimeProgress, getProgressStatus } = require('./timeProgress');
const { formatDateInTimeZone } = require('./businessDate');

// A missing mode is a legacy API/test object, not evidence of an operating goal.
const isContinuous = p => p?.management_mode === 'continuous';
function managementPeriod(options = {}) {
  const now = options.now || new Date();
  const date = formatDateInTimeZone(now);
  return { year: Number(options.year) || Number(date.slice(0, 4)), quarter: options.quarter || `Q${Math.ceil(Number(date.slice(5, 7)) / 3)}` };
}
function projectProgressText(p) {
  if (!isContinuous(p)) return `交付进度 ${Number(p?.progress_pct) || 0}%`;
  const goal = p.cycle_goal;
  if (!goal || p.goal_attainment_pct == null) return '未设置本期目标';
  return `${goal.year} ${goal.quarter} ${goal.metric_name}：${Number(goal.actual_value)} / ${Number(goal.target_value)} ${goal.unit || ''}（达成 ${p.goal_attainment_pct}%）`;
}

/** One management contract shared by list, cockpit, reports and AI. Never infer output from elapsed time. */
function projectManagement(project, cycleGoal = null, options = {}) {
  const p = project?.toJSON ? project.toJSON() : { ...project };
  const now = options.now || new Date();
  const period = managementPeriod(options);
  const continuous = isContinuous(p);
  const goal = continuous && cycleGoal && Number(cycleGoal.year) === period.year && cycleGoal.quarter === period.quarter
    ? (cycleGoal.toJSON ? cycleGoal.toJSON() : { ...cycleGoal }) : null;
  const validTarget = goal && Number.isFinite(Number(goal.target_value)) && Number(goal.target_value) > 0;
  const hasActual = goal && goal.actual_value != null && Number.isFinite(Number(goal.actual_value));
  const attainment = validTarget && hasActual ? Math.round(Number(goal.actual_value) / Number(goal.target_value) * 10000) / 100 : null;
  let operating = '待评估', reason = '缺少本期目标或检查点，暂不能判断运营是否达标。';
  if (p.status === '完成') { operating = '已结束'; reason = '项目已结束；历史目标和进展仍保留。'; }
  else if (p.status === '阻塞中') { operating = '阻塞中'; reason = p.block_reason || p.risk_desc || '负责人已报告阻塞，需要明确解除动作。'; }
  else if (p.status === '风险') { operating = '需关注'; reason = p.risk_desc || p.block_reason || '负责人已报告风险。'; }
  else if (continuous && validTarget && hasActual && goal.checkpoint_value != null && goal.checkpoint_date) {
    const today = formatDateInTimeZone(now);
    if (String(goal.checkpoint_date) > today) reason = `检查点为 ${goal.checkpoint_date}，尚未到评估日期。`;
    else if (Number(goal.actual_value) < Number(goal.checkpoint_value)) {
      operating = '需关注'; reason = `${goal.checkpoint_date} 检查点计划 ${Number(goal.checkpoint_value)} ${goal.unit || ''}，实际 ${Number(goal.actual_value)} ${goal.unit || ''}。`;
    } else { operating = '正常运营'; reason = '已达到约定检查点，未报告风险或阻塞。'; }
  }
  const tp = continuous ? getQuarterTimeProgress(period.quarter, period.year, now) : getProjectTimeProgress(p, now);
  const progressStatus = continuous ? (operating === '待评估' ? null : ['需关注', '阻塞中'].includes(operating) ? 'behind' : p.status === '完成' ? 'ahead' : 'on_track') : p.status === '完成' ? 'ahead' : getProgressStatus(Number(p.progress_pct) || 0, tp);
  const due = continuous ? p.action_due_date : p.due_date;
  const today = formatDateInTimeZone(now);
  const daysUntil = due ? Math.round((Date.parse(String(due).slice(0, 10) + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000) : null;
  const out = { ...p, management_mode: continuous ? 'continuous' : 'delivery', goal_period: period, cycle_goal: goal, goal_attainment_pct: attainment,
    operating_status: continuous ? operating : (p.status === '完成' ? '已结束' : p.status), operating_status_reason: continuous ? reason : '按项目交付进度和项目时间窗口评估。',
    time_progress: tp, progress_status: progressStatus, severe_warning: p.status !== '完成' && progressStatus === 'behind', is_risk: p.status === '风险' || p.status === '阻塞中',
    days_until_due: Number.isFinite(daysUntil) ? daysUntil : null, days_until: Number.isFinite(daysUntil) ? daysUntil : null,
    is_due_soon: p.status !== '完成' && Number.isFinite(daysUntil) && daysUntil >= 0 && daysUntil <= 7 };
  out.project_progress_text = projectProgressText(out);
  return out;
}
module.exports = { isContinuous, managementPeriod, projectManagement, projectProgressText };
