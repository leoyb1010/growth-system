/**
 * 风险规则引擎
 * 规则+LLM混合：规则先提炼，LLM再润色
 */

const RISK_KEYWORDS = ['等待', '延期', '协调', '未确认', '资源不足', '卡住', '阻塞', '停滞', '无法推进', '待定', '不确定', '风险'];

// type → 人类可读标签
const RISK_TYPE_LABELS = {
  overdue: '已逾期',
  due_soon: '即将到期',
  due_approaching: '到期临近',
  stale_high: '长期未更新',
  stale_medium: '未更新',
  status_risk: '状态异常',
  progress_behind: '进度落后',
  progress_warning: '进度偏慢',
  cycle_goal_behind: '周期检查点未达成',
  cycle_goal_unknown: '周期目标待评估',
  textual_risk: '文本风险',
  priority_mismatch: '优先级错配',
  decision_gap: '缺决策人',
};

/**
 * 将风险源 type 转为人类可读标签
 */
function getRiskLabel(type) {
  return RISK_TYPE_LABELS[type] || type;
}

/**
 * 计算项目风险信号
 * @param {Object} project - 项目对象
 * @param {Object} derivedSignals - 衍生信号 { staleDays, dueInDays, progressRisk, textualRiskSignals }
 * @returns {Object} { riskLevel, riskSources }
 */
function evaluateProjectRisk(project, derivedSignals) {
  const sources = [];

  // 规则1：截止时间临近
  const deadlineDays = project.management_mode === 'continuous' ? derivedSignals.actionDueInDays : derivedSignals.dueInDays;
  const deadlineLabel = project.management_mode === 'continuous' ? '下一步动作' : '';
  if (deadlineDays != null) {
    if (deadlineDays <= 0 && project.status !== '完成') {
      sources.push({ type: 'overdue', severity: 'high', desc: `${deadlineLabel}已逾期${Math.abs(deadlineDays)}天` });
    } else if (deadlineDays <= 3 && project.status !== '完成') {
      sources.push({ type: 'due_soon', severity: 'high', desc: `${deadlineLabel}距截止日仅${deadlineDays}天` });
    } else if (deadlineDays <= 7 && project.status !== '完成') {
      sources.push({ type: 'due_approaching', severity: 'medium', desc: `${deadlineLabel}距截止日${deadlineDays}天` });
    }
  }

  // 规则2：长时间未更新。已完成的项目不需要再更新进展，
  // 缺这个守卫会让「学库联调(已完成)」这类行每天产出「已15天未更新」的高危信号。
  const isDone = project.status === '完成';
  if (!isDone && derivedSignals.staleDays >= 7) {
    sources.push({ type: 'stale_high', severity: 'high', desc: `已${derivedSignals.staleDays}天未更新` });
  } else if (!isDone && derivedSignals.staleDays >= 3) {
    sources.push({ type: 'stale_medium', severity: 'medium', desc: `${derivedSignals.staleDays}天未更新` });
  }

  // 规则3：状态标记
  if (project.status === '风险' || project.status === '阻塞中') {
    sources.push({ type: 'status_risk', severity: 'high', desc: `项目状态：${project.status}` });
  }

  // 规则4：进度落后于时间。
  // 原来把 progressRisk==='on_track' 当成「略落后」——而 getProgressStatus 的 on_track 区间是
  // [时间进度−5, 时间进度+5)，**包含超前不足 5 个点的项目**，等于把一批正常甚至领先的项目
  // 每天报成落后（实测 Q3 进度≈64% 时，15 个在办项目里有 9 个进度在 60–65 落进这一档）。
  // 「略落后」必须用真实数值判：确实低于时间进度、但差距在 5 个点以内。
  if (!isDone && project.management_mode === 'continuous') {
    const status = derivedSignals.operatingStatus || project.operating_status;
    if (status === '需关注' && project.status !== '风险') sources.push({ type: 'cycle_goal_behind', severity: 'medium', desc: project.operating_status_reason || '周期检查点未达成' });
    if (status === '待评估') sources.push({ type: 'cycle_goal_unknown', severity: 'medium', desc: project.operating_status_reason || '周期目标资料不足，待评估' });
  } else if (!isDone && derivedSignals.progressRisk === 'behind') {
    sources.push({ type: 'progress_behind', severity: 'high', desc: '进度严重落后于时间进度' });
  } else if (!isDone && derivedSignals.progressPct != null && derivedSignals.timeProgressPct != null
             && derivedSignals.timeProgressPct - derivedSignals.progressPct >= 1) {
    // 下限 1 个点：差 0.1 个点会四舍五入成「略落后 0 个点」，那是噪音不是信号
    const gap = derivedSignals.timeProgressPct - derivedSignals.progressPct;
    sources.push({ type: 'progress_warning', severity: 'medium', desc: `进度略落后于时间进度 ${gap.toFixed(0)} 个点` });
  }

  // 规则5：文本风险词
  if (derivedSignals.textualRiskSignals && derivedSignals.textualRiskSignals.length > 0) {
    sources.push({
      type: 'textual_risk',
      severity: 'medium',
      desc: `文本含风险词：${derivedSignals.textualRiskSignals.join('、')}`
    });
  }

  // 规则6：高优先级但状态异常
  if (project.priority === '高' && project.status !== '完成' && project.status !== '进行中' && project.status !== '合作中') {
    sources.push({ type: 'priority_mismatch', severity: 'medium', desc: `高优先级项目状态为${project.status}` });
  }

  // 规则7：需要决策但无人负责
  if (project.decision_needed && !project.decision_owner_user_id) {
    sources.push({ type: 'decision_gap', severity: 'medium', desc: '需要决策但未指定决策人' });
  }

  // 汇总风险等级
  const hasHigh = sources.some(s => s.severity === 'high');
  const hasMedium = sources.some(s => s.severity === 'medium');
  const riskLevel = hasHigh ? 'high' : hasMedium ? 'medium' : 'low';

  return { riskLevel, riskSources: sources };
}

/**
 * 检测文本中的风险词
 */
function detectRiskKeywords(text) {
  if (!text) return [];
  return RISK_KEYWORDS.filter(kw => text.includes(kw));
}

/**
 * 负责人负载分析
 * @param {Array} projects - 项目列表
 * @returns {Object} { ownerLoads: { [ownerName]: { total, highRisk } } }
 */
function analyzeOwnerLoad(projects) {
  const loads = {};
  projects.forEach(p => {
    const owner = p.owner_name || '未知';
    if (!loads[owner]) loads[owner] = { total: 0, highRisk: 0, projects: [] };
    loads[owner].total++;
    if (p.status === '风险' || p.status === '阻塞中' || p.priority === '高') {
      loads[owner].highRisk++;
    }
    loads[owner].projects.push(p.name);
  });
  return loads;
}

module.exports = {
  evaluateProjectRisk,
  detectRiskKeywords,
  analyzeOwnerLoad,
  getRiskLabel,
  RISK_TYPE_LABELS,
  RISK_KEYWORDS
};
