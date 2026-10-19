const { withProjectCycles } = require('../../services/projectCycleService');
const { projectProgressText } = require('../../utils/projectManagement');
/**
 * 项目机会延展引擎
 * ------------------------------------------------------------------
 * 回答的问题：这个项目里已经攒下的资产（合作方 / 渠道 / 能力 / 客群），
 * 还能往哪里延展？——现有的 AI 项目诊断只判风险（哪里要出事），不推机会（还能做什么）。
 *
 * 四类推理：
 *   1. 同伙伴跨业务：同一合作方出现在多个项目，或项目里提到对方还有别的业务线
 *   2. 渠道复用    ：已跑通的渠道 × 还没上过该渠道的产品线
 *   3. 补预测缺口  ：预测缺口最大的指标 × 本项目能贡献该指标的资产
 *   4. 模式复制    ：本项目已验证有效的做法 × 处境相近的其他项目
 *
 * 诚实规则（与系统其余部分一致）：
 *   · 每条机会必须带「依据」，依据只能引用真实存在的项目文本/指标，不许泛泛而谈
 *   · 信息不足时明确返回「信息不足以给出延展建议」，不硬凑
 *   · 只提出，不决定：产出是候选，须人工采纳才进入执行体系
 *
 * 触发方式：手动（项目详情页点击）。不进周报、不主动推送——保持克制。
 */
const llmProvider = require('./aiLLMProvider');
const { createCacheKey, getCached, setCached } = require('../../services/aiCacheService');
const { Project, Department, ProjectUpdateLog } = require('../../models');
const { Op } = require('sequelize');
const { projectWhere } = require('../../utils/projectAnalysisScope');
const { normalizeOpportunityInternal } = require('../utils/aiSchemas');

const CACHE_TTL = 24 * 3600;   // 项目文本一天内基本不变，缓存一天，控制 LLM 用量
const MAX_PEER_PROJECTS = 12;  // 参与关联推理的同范围项目数上限

const SYSTEM_PROMPT = `你是网易有道增长团队的业务分析助手。你的任务是基于「已经录入的真实项目信息」，
给出这个项目可以延展的业务机会。

严格要求：
1. 每条机会必须给出"依据"，依据只能引用我提供给你的项目信息中确实出现过的内容（合作方名称、渠道、
   产品线、已完成的动作、数据）。不许引入我没提供的外部事实，不许编造合作方或数据。
2. 如果提供的信息不足以支撑任何有价值的延展建议，就明确说信息不足，不要硬凑。
3. 机会要具体到"可以做什么"，不要写"加强协同""深化合作"这类空话。
4. 持续运营项目按周期目标和检查点评估，时间只参考，不得把历史百分比当作业务成果；待评估不代表正常。
5. 每条标注置信度：high（依据充分且路径清晰）/ medium（方向成立但需验证）/ low（仅为线索）。

只输出 JSON，格式：
{"opportunities":[{"type":"partner_crossover|channel_reuse|fill_gap|pattern_copy","title":"一句话机会",
"rationale":"依据：引用具体项目信息","action":"建议的第一步动作","confidence":"high|medium|low",
"related_projects":["相关项目名"]}],"insufficient":false,"note":"信息不足时说明缺什么"}`;

/** 部门本季 KPI 与全年 GMV 预测缺口 → 提示词文本（取不到返回空串，不编） */
async function gapContext(project, scope = {}) {
  try {
    const { deptKpiContext } = require('../../services/projectHealthCheckService');
    const k = await deptKpiContext(project, null, { includeForecast: ['all', 'department'].includes(scope.type) });
    const lines = (k.kpis || []).map((r) => `${k.quarter} ${r.indicator}：实际 ${r.actual}${r.unit || ''} / 目标 ${r.target}${r.unit || ''}${r.rate_pct != null ? `（完成 ${r.rate_pct}%）` : ''}`);
    if (k.forecast) lines.push(`全年 ${k.forecast.indicator} 预测：目标 ${k.forecast.target_year}${k.forecast.unit}，预计${k.forecast.gap_year > 0 ? `缺口 ${k.forecast.gap_year}` : `富余 ${-k.forecast.gap_year}`}${k.forecast.unit}，达成概率 ${k.forecast.prob_year_pct}%`);
    return lines.join('\n');
  } catch (e) {
    return '';
  }
}

function textOf(p) {
  return [
    `项目：${p.name}`,
    p.dept_name ? `部门：${p.dept_name}` : '',
    p.owner_name ? `负责人：${p.owner_name}` : '',
    p.status ? `状态：${p.operating_status || p.status}（${projectProgressText(p)}）` : '',
    p.goal ? `目标：${p.goal}` : '',
    p.weekly_progress ? `本周进展：${p.weekly_progress}` : '',
    p.next_week_focus ? `下周安排：${p.next_week_focus}` : '',
    p.risk_desc ? `风险：${p.risk_desc}` : '',
  ].filter(Boolean).join('\n');
}

/**
 * 生成某项目的延展机会。
 * @param {number} projectId
 * @param {object} scope 已解析的数据范围 { type, value, deptId, userId, userName }
 */
async function suggestOpportunities(projectId, scope = {}) {
  const authorized = projectWhere(scope);
  const project = await Project.findOne({
    where: { [Op.and]: [{ id: projectId }, authorized] },
    include: [{ model: Department, attributes: ['name'] }],
  });
  if (!project) return { ok: false, message: '项目不存在或无权分析', status: 403 };

  const [self] = await withProjectCycles([{ ...project.toJSON(), dept_name: project.Department?.name }]);

  // 同范围的其他在办项目（用于跨项目关联）。2026-10：已完成项目真正排除——此前注释说不参与，
  // 查询却没过滤，模型会把收尾项目当成「当前可协同」的伙伴。
  const peerWhere = { [Op.and]: [authorized, { id: { [Op.ne]: projectId }, deleted_at: null, status: { [Op.ne]: '完成' } }] };
  const peers = await Project.findAll({
    where: peerWhere,
    include: [{ model: Department, attributes: ['name'] }],
    order: [['updated_at', 'DESC']],
    limit: MAX_PEER_PROJECTS,
  });
  const peerRows = await withProjectCycles(peers.map((p) => ({ ...p.toJSON(), dept_name: p.Department?.name })));

  // 最近更新日志作为补充语料
  const logs = await ProjectUpdateLog.findAll({
    where: { project_id: projectId },
    order: [['update_date', 'DESC']],
    limit: 5,
    raw: true,
  });

  // 「补预测缺口」类推理需要真实的缺口数字（2026-10：此前提示词里写了这一类，却从不提供 KPI/预测）
  const gap = await gapContext(self, scope);

  const cacheKey = createCacheKey('project_opportunity', {
    version: 3,
    id: projectId,
    scope,
    // Hash every actual input, not just the number of peers. Ownership is checked above on every hit.
    fingerprint: { self: textOf(self), peers: peerRows.map(p => [p.id, textOf(p)]), logs: logs.map(l => [l.id, l.update_date, l.progress_content]), gap },
  });
  const cached = await getCached(cacheKey);
  if (cached) return { ok: true, cached: true, ...cached };

  const userPrompt = [
    '【本项目】',
    textOf(self),
    logs.length ? `\n【本项目最近进展日志】\n${logs.map((l) => `${l.update_date}：${l.progress_content}`).join('\n')}` : '',
    gap ? `\n【所属部门指标与全年预测缺口（用于 fill_gap 类机会，只能引用这些数字）】\n${gap}` : '',
    peerRows.length ? `\n【同范围的其他项目（用于寻找可复用的合作方/渠道/模式）】\n${peerRows.map(textOf).join('\n---\n')}` : '',
    '\n请基于以上真实信息，给出这个项目可延展的业务机会。',
  ].filter(Boolean).join('\n');

  let parsed;
  try {
    // 2026-10：走 chatJSON（进 ai_call_logs、截断算失败）+ schema 规范化，替代贪婪正则抠 JSON
    parsed = await llmProvider.chatJSON({
      systemPrompt: SYSTEM_PROMPT,
      userPrompt,
      taskType: 'project_opportunity',
      userId: scope.userId > 0 ? scope.userId : null,
      fallback: null,
      normalize: normalizeOpportunityInternal,
      responseFormat: false,
      reasoningEffort: 'none',
      maxTokens: 2000,
    });
  } catch (e) {
    return { ok: false, message: `分析失败：${e.message}` };
  }
  if (!parsed || !Array.isArray(parsed.opportunities)) {
    return { ok: false, message: '分析结果格式异常，请重试' };
  }

  // 过滤掉没有依据的条目——无依据不出，是这套系统的一贯规则
  const opportunities = parsed.opportunities
    .filter((o) => o && o.title && o.rationale && String(o.rationale).trim().length >= 8)
    .slice(0, 5);

  const result = {
    project_id: projectId,
    project_name: self.name,
    context_project_ids: [self.id, ...peerRows.map(p => p.id)],
    opportunities,
    insufficient: !!parsed.insufficient || opportunities.length === 0,
    note: parsed.note || (opportunities.length === 0 ? '当前项目信息不足以给出有依据的延展建议，可补充目标与进展后重试。' : ''),
    generated_at: new Date().toISOString(),
  };
  await setCached(cacheKey, 'project_opportunity', result, CACHE_TTL);
  return { ok: true, cached: false, ...result };
}

module.exports = { suggestOpportunities, _internal: { textOf, SYSTEM_PROMPT } };
