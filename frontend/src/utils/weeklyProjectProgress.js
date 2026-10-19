// Saved report rows are immutable facts; do not fetch/enrich them with current project values.
export const weeklyProjectProgress = (project = {}) => {
  if (project.management_mode !== 'continuous') return project.progress_pct == null ? '—' : `${project.progress_pct}%`;
  if (project.project_progress_text) return project.project_progress_text;
  const goal = project.cycle_goal;
  if (!goal || project.goal_attainment_pct == null) return '未记录周期目标 · 待评估';
  return `${goal.metric_name} ${goal.actual_value} / ${goal.target_value} ${goal.unit || ''}（达成 ${project.goal_attainment_pct}%）`;
};
export const weeklyProjectStatus = (project = {}) => project.management_mode === 'continuous'
  ? (project.operating_status || '待评估') : (project.status || '—');
