import { fmtAmount } from './format';

/** 持续运营的指标只来自明确录入的周期目标；旧进度保留作历史，不参与运营判断。 */
export const isContinuous = (p) => p?.management_mode === 'continuous';
export const goalPctOf = (p) => {
  if (!isContinuous(p)) return Number.isFinite(Number(p?.progress_pct)) ? Number(p.progress_pct) : 0;
  if (p?.goal_attainment_pct != null && Number.isFinite(Number(p.goal_attainment_pct))) return Number(p.goal_attainment_pct);
  const g = p?.cycle_goal;
  return g?.actual_value != null && Number(g.target_value) > 0 ? Number(g.actual_value) / Number(g.target_value) * 100 : null;
};
export const projectMetricText = (p) => {
  if (!isContinuous(p)) return `${Math.round(goalPctOf(p))}%`;
  const g = p?.cycle_goal;
  return g ? `${fmtAmount(g.actual_value)} / ${fmtAmount(g.target_value)} ${g.unit || ''}`.trim() : '尚未设置周期目标';
};
export const operatingStatusOf = (p) => {
  if (!isContinuous(p)) return p?.status || '未启动';
  if (p?.operating_status) return p.operating_status;
  if (p?.status === '完成') return '已结束';
  if (p?.status === '阻塞中') return '阻塞中';
  if (p?.status === '风险') return '需关注';
  return '待评估';
};
export const operatingToneOf = (p) => ({ '正常运营': 'upSoft', '需关注': 'downSoft', '阻塞中': 'down', '已结束': 'up', '待评估': 'mute' }[operatingStatusOf(p)] || 'mute');
export const goalPeriodOf = (p) => {
  const now = new Date();
  return { year: p?.cycle_goal?.year || p?.goal_period?.year || now.getFullYear(), quarter: p?.cycle_goal?.quarter || p?.goal_period?.quarter || `Q${Math.floor(now.getMonth() / 3) + 1}` };
};
export const managementSummary = (p) => isContinuous(p)
  ? `持续运营，${operatingStatusOf(p)}，${projectMetricText(p)}${p?.cycle_goal?.metric_name ? `（${p.cycle_goal.metric_name}）` : ''}；${p?.operating_status_reason || '需根据目标检查点与实际风险评估'}`
  : `交付进度 ${projectMetricText(p)}`;
