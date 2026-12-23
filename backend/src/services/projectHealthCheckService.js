const { markScoped } = require('../utils/scopeWhere');
/**
 * 项目体检 2.0（2026-10 主动能力 P1-7）
 * ------------------------------------------------------------------
 * 旧版 AI 项目诊断（aiProjectDiagnosisService）的提示词只拿到每个项目一行摘要，
 * 还要求模型给 owner_id 却不提供任何 ID。体检 2.0 把一个项目的「全量事实」喂进去：
 *   · 项目全部字段（目标/本周进展/下周重点/截止/需决策/阻塞原因/下一步/优先级…）
 *   · 最近 30 条更新日志（进展、状态、进度、下一步的时间序列）
 *   · 所属部门本季 KPI（GMV 精确匹配 'GMV'）+ 部门全年预测缺口/达成概率
 *   · 同范围的相似项目（同类型或同部门，按调用人的数据范围收窄）
 *   · 候选负责人（带 ID，按调用人能指派的范围收窄）——建议的 owner_user_id 只能从这里选
 * 推理：与 AI 助理同一套思考模型（AI_ASSISTANT_MODEL），思考档 AI_PROACTIVE_REASONING_EFFORT（默认 medium）。输出按 aiSchemas.normalizeHealthCheck 白名单化。
 * LLM 不可用/失败/不合格 → 规则版体检（置信「低」），照样落库、照样能转行动项。
 *
 * 触发：手动（POST /projects/:id/health-check）、Agent「诊断项目」、每周一 08:30 批量
 * （风险/阻塞/7 天未更新的项目必检；进行中/合作中且 14 天内没体检过的补检，总数不超过 HEALTH_CHECK_BATCH_MAX）。
 */
const crypto = require('crypto');
const { withProjectCycles } = require('./projectCycleService');
const { projectReportFields, projectLogReportFields } = require('../utils/projectReportSnapshot');
const moment = require('moment');
const { Op } = require('sequelize');
const {
  Project, ProjectUpdateLog, ProjectHealthCheck, Kpi, Department, User, ActionItem, AiFeedback,
} = require('../models');
const { projectWhere } = require('../utils/projectAnalysisScope');
const { normalizeHealthCheck, normalizeDate } = require('../ai/utils/aiSchemas');
const { todayString, addDays } = require('../utils/businessDate');
const { periodAt, inProjectPeriod } = require('../utils/projectPeriod');

const DAILY_LIMIT = Math.max(1, Number(process.env.HEALTH_CHECK_DAILY_LIMIT_PER_USER || 10));
const STALE_DAYS = 7;
const REFRESH_DAYS = 14;                                 // 14 天内体检过的不重复体检
const BATCH_MAX = Math.max(1, Number(process.env.HEALTH_CHECK_BATCH_MAX || 15)); // 周一批量上限
const inFlight = new Set();

const SYSTEM_PROMPT = `你是网易有道增长团队的项目体检助手。我会给你一个重点项目的全部字段、最近的更新日志、所属部门的季度指标与全年预测缺口、相似项目，以及候选负责人名单（带 ID）。
任务：给出这个项目的体检结论，回答「卡在哪、上周说的下一步做了没有、接下来会牵动什么、对部门缺口能贡献多少、具体该谁在什么时候做什么」。
严格要求：
1. 只基于给定事实，不许引入外部信息、不许编造合作方/数据/人名。引用数字必须来自输入。
2. followthrough：对照「上周的下一步」（last_next_action，已给出）与之后的更新日志，判断是否兑现；无法判断填 null。
3. suggestions 最多 4 条，每条是一个可执行动作；owner_user_id 只能从候选负责人名单里选 ID，拿不准填 null；due_date 用 YYYY-MM-DD，必须在今天之后 60 天内，拿不准填 null。
4. gap_contribution.amount_wan：只有项目目标或进展里有明确金额时才估算（单位万元），否则 null，并在 note 里说明依据或缺什么。
5. confidence：高（事实充分、结论直接）/ 中（方向成立但缺数据）/ 低（信息很少）。
6. 持续运营项目按周期目标/检查点/运营状态判断；时间只作参考，旧百分比不可与时间比较。历史日志没有周期目标快照时标明未知，不得拿当前目标值回填；检查点未到/未设置不能推断运营正常。交付项目才看整体完成百分比。
7. 不要出现「利润」「净利润」。
只输出 JSON：{"root_cause":"一句话根因(60字内)","followthrough":{"fulfilled":true,"note":"依据"},"extension":{"next_steps":["…"],"knock_on":["连带影响"],"dependencies":["依赖谁/什么"],"risks":["…"]},"gap_contribution":{"amount_wan":null,"note":"…"},"suggestions":[{"title":"…","owner_user_id":null,"due_date":null}],"confidence":"中"}`;

const clip = (v, n) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, n));

function fingerprintOf(project, latestLogId) {
  const updated = project.updated_at ? new Date(project.updated_at).toISOString() : '';
  return crypto.createHash('sha256').update(`operating-v1|${project.management_mode || 'delivery'}|${project.id}|${updated}|${latestLogId || 0}`).digest('hex');
}

/** 上周的「下一步」：至少 5 天前的最近一条带 next_action 的日志；没有则取项目当前 next_action */
function lastNextActionOf(logs, project, today = todayString()) {
  const cutoff = addDays(today, -5);
  const old = [...logs].reverse().find((l) => l.next_action && String(l.update_date) <= cutoff);
  if (old) return clip(old.next_action, 300);
  return project.next_action ? clip(project.next_action, 300) : null;
}

/** 调用人能把行动项派给谁：self → 只有自己；department → 本部门；all → 项目部门成员 + 项目负责人 */
async function candidateOwners(project, scope) {
  const type = scope?.type;
  const internal = { status: 'active', role: { [Op.notIn]: ['cps_channel_user', 'cps_channel_viewer', 'supervisor'] } };
  let where;
  if (type === 'self') where = { ...internal, id: Number(scope.userId) || -1 };
  else if (type === 'department') where = { ...internal, dept_id: Number(scope.deptId) || -1 };
  else if (type === 'all') {
    const ids = [project.owner_user_id, project.action_owner_user_id].map(Number).filter((n) => Number.isInteger(n) && n > 0);
    where = { ...internal, [Op.or]: [{ dept_id: project.dept_id }, ...(ids.length ? [{ id: { [Op.in]: ids } }] : [])] };
  } else return [];
  const rows = await User.findAll({ where, attributes: ['id', 'name', 'role', 'dept_id'], order: [['id', 'ASC']], limit: 20, raw: true });
  return rows.map((u) => ({ id: u.id, name: u.name, role: u.role }));
}

async function deptKpiContext(project, forecastCache, { includeForecast = true } = {}) {
  const { quarter, year } = periodAt(new Date());
  const kpis = await Kpi.findAll({ where: markScoped({ dept_id: project.dept_id, quarter, year }), attributes: ['indicator_name', 'target', 'actual', 'unit'], raw: true }).catch(() => []);
  const rows = kpis.filter((k) => Number(k.target) > 0 || Number(k.actual) > 0).slice(0, 6).map((k) => ({
    indicator: k.indicator_name, target: Number(k.target), actual: Number(k.actual), unit: k.unit,
    rate_pct: Number(k.target) > 0 ? Math.round((Number(k.actual) / Number(k.target)) * 100) : null,
  }));
  let forecast = null;
  const key = project.dept_id;
  if (!includeForecast) forecast = null;
  else if (forecastCache && forecastCache.has(key)) forecast = forecastCache.get(key);
  else {
    try {
      const fc = await require('./dashboardForecastService').getForecast({ deptFilter: project.dept_id });
      const gmv = (fc?.indicators || []).find((i) => i.name === 'GMV'); // GMV 铁律：精确匹配
      const fy = gmv?.achievement?.full_year;
      forecast = fy ? { indicator: 'GMV', unit: gmv.unit || '万元', target_year: Math.round(Number(fy.target) || 0), gap_year: Math.round(Number(fy.gap) || 0), prob_year_pct: Math.round(Number(fy.prob_pct) || 0) } : null;
    } catch (e) { forecast = null; }
    if (forecastCache) forecastCache.set(key, forecast);
  }
  return { quarter, year, kpis: rows, forecast };
}

async function similarProjects(project, scope) {
  const rows = await Project.findAll({
    where: { [Op.and]: [projectWhere(scope), { id: { [Op.ne]: project.id } }, { [Op.or]: [{ type: project.type }, { dept_id: project.dept_id }] }] },
    attributes: ['id', 'name', 'type', 'status', 'management_mode', 'progress_pct', 'goal', 'next_action'],
    order: [['updated_at', 'DESC']],
    limit: 5,
    raw: true,
  });
  return (await withProjectCycles(rows)).map((p) => ({ name: p.name, type: p.type, status: p.status, ...projectReportFields(p), progress_pct: p.management_mode === 'continuous' ? null : p.progress_pct, goal: clip(p.goal, 80), next_action: clip(p.next_action, 60) }));
}

async function buildInputs(project, scope, opts = {}) {
  [project] = await withProjectCycles([project]);
  const logs = await ProjectUpdateLog.findAll({ where: { project_id: project.id }, order: [['update_date', 'DESC'], ['id', 'DESC']], limit: 30, raw: true });
  logs.reverse(); // 时间正序
  const dept = await Department.findByPk(project.dept_id, { attributes: ['name'], raw: true }).catch(() => null);
  const owners = await candidateOwners(project, scope);
  const [kpi, similar] = await Promise.all([deptKpiContext(project, opts.forecastCache, { includeForecast: ['all', 'department'].includes(scope?.type) }), similarProjects(project, scope)]);
  const lastNextAction = lastNextActionOf(logs, project);
  return {
    logs, owners, lastNextAction,
    payload: {
      today: todayString(),
      project: {
        id: project.id, name: project.name, type: project.type, dept: dept?.name || null,
        owner_name: project.owner_name, priority: project.priority, status: project.status, ...projectReportFields(project), progress_pct: project.management_mode === 'continuous' ? null : project.progress_pct,
        goal: clip(project.goal, 400), weekly_progress: clip(project.weekly_progress, 800), next_week_focus: clip(project.next_week_focus, 400),
        risk_desc: clip(project.risk_desc, 300), block_reason: clip(project.block_reason, 300), next_action: clip(project.next_action, 300),
        action_due_date: project.action_due_date || null, due_date: project.due_date || null,
        decision_needed: !!project.decision_needed, quarter: project.quarter, year: project.year,
        last_updated: project.updated_at ? moment(project.updated_at).format('YYYY-MM-DD') : null,
      },
      last_next_action: lastNextAction,
      update_logs: logs.map((l) => ({ date: l.update_date, status: l.status, ...projectLogReportFields(project, l), progress_pct: project.management_mode === 'continuous' ? null : l.progress_pct, progress: clip(l.progress_content, 200), next_action: clip(l.next_action, 120), risk: clip(l.risk_desc, 120) })),
      dept_kpi: kpi,
      similar_projects: similar,
      candidate_owners: owners.map((o) => ({ id: o.id, name: o.name })),
    },
  };
}

/** 规则版体检：不依赖 LLM 也要给出能用的结论 */
function ruleCheck(project, inputs) {
  const today = todayString();
  const staleDays = project.updated_at ? moment(today).diff(moment(project.updated_at).startOf('day'), 'days') : null;
  const causes = [];
  if (project.status === '阻塞中' || project.status === '风险') causes.push(`状态为${project.status}${project.block_reason ? `：${clip(project.block_reason, 40)}` : project.risk_desc ? `：${clip(project.risk_desc, 40)}` : ''}`);
  if (staleDays != null && staleDays >= STALE_DAYS) causes.push(`已 ${staleDays} 天未更新`);
  if (project.management_mode !== 'continuous' && project.due_date && String(project.due_date) < today && project.status !== '完成') causes.push(`已过预计完成日 ${project.due_date}`);
  if (inputs.payload?.project?.operating_status === '待评估') causes.push('周期目标或检查点资料不足，待评估');
  if (project.management_mode === 'continuous' && project.action_due_date && String(project.action_due_date) < today && project.status !== '完成') causes.push(`下一步动作已过截止日 ${project.action_due_date}`);
  if (!project.next_action) causes.push('没有明确的下一步动作');
  const ownerOk = inputs.owners.find((o) => Number(o.id) === Number(project.owner_user_id));
  const due = normalizeDate(project.action_due_date);
  return {
    confidence: '低',
    root_cause: causes.length ? causes.join('；').slice(0, 120) : '未发现明显卡点，信息有限',
    followthrough: { last_next_action: inputs.lastNextAction, fulfilled: null, note: '规则版无法判断兑现情况' },
    extension: { next_steps: project.next_action ? [clip(project.next_action, 120)] : [], knock_on: [], dependencies: [], risks: project.risk_desc ? [clip(project.risk_desc, 120)] : [] },
    gap_contribution: { amount_wan: null, note: '规则版不估算贡献' },
    suggestions: [{
      title: project.next_action ? clip(project.next_action, 120) : '补充本周进展与下一步动作',
      owner_user_id: ownerOk ? ownerOk.id : null,
      owner_name: ownerOk ? ownerOk.name : null,
      due_date: due && due >= today ? due : null,
    }],
  };
}

/**
 * 跑一次体检并落库。
 * @param {object} project Project 实例或行
 * @param {{scope: object, userId?: number|null, trigger?: string, forecastCache?: Map}} opts
 */
async function runCheck(project, { scope, userId = null, trigger = 'manual', forecastCache = null } = {}) {
  const inputs = await buildInputs(project, scope, { forecastCache });
  const llm = require('../ai/services/aiLLMProvider');
  let result = null;
  let model = 'rule';
  if (llm.isAvailable()) {
    try {
      // 与 AI 助理同一套思考模型（网关默认主模型不思考）；JSON 任务用中档思考，避免推理吃光 max_tokens
      const thinkingModel = process.env.AI_ASSISTANT_MODEL || 'cn/kimi-k3.1-pro-highspeed';
      const callOpts = {
        systemPrompt: SYSTEM_PROMPT,
        prompt: JSON.stringify(inputs.payload),
        taskType: 'project_health_check',
        userId,
        fallback: null,
        normalize: (out) => normalizeHealthCheck(out, { candidateOwners: inputs.owners, lastNextAction: inputs.lastNextAction }),
        model: thinkingModel,
        reasoningEffort: process.env.AI_PROACTIVE_REASONING_EFFORT || 'medium',
        maxTokens: 4096,
        temperature: 0.3,
      };
      result = await llm.chatJSON(callOpts);
      if (result) model = thinkingModel;
    } catch (e) {
      console.error(`[项目体检] 项目 ${project.id} LLM 失败，降级规则版:`, e.message);
      result = null;
    }
  }
  if (result) {
    // 截止日不得早于今天（模型偶尔给过去日期）
    const today = todayString();
    result.suggestions = result.suggestions.map((s) => ({ ...s, due_date: s.due_date && s.due_date >= today ? s.due_date : null }));
  }
  const final = result || ruleCheck(project, inputs);
  const latestLogId = inputs.logs.length ? inputs.logs[inputs.logs.length - 1].id : 0;
  const row = await ProjectHealthCheck.create({
    project_id: project.id,
    user_id: userId,
    trigger,
    model,
    generated_by: result ? 'ai' : 'rule',
    confidence: final.confidence,
    // project_snapshot：体检时的进度/状态，闭环页据此对照「行动完成后指标有没有动」
    result_json: JSON.stringify({ ...final, adopted: {}, project_snapshot: { ...inputs.payload.project, progress_pct: project.management_mode === 'continuous' ? null : project.progress_pct, status: project.status } }),
    input_fingerprint: fingerprintOf(project, latestLogId),
  });
  return row;
}

function parseResult(row) {
  try { return JSON.parse(row.result_json) || {}; } catch (e) { return {}; }
}

/** 是否过期：项目或其日志在体检后变化过，或体检超过 7 天 */
async function isStale(row, project) {
  if (!row) return false;
  if (moment().diff(moment(row.created_at), 'days') >= STALE_DAYS) return true;
  const latest = await ProjectUpdateLog.findOne({ where: { project_id: project.id }, order: [['update_date', 'DESC'], ['id', 'DESC']], attributes: ['id'], raw: true });
  return row.input_fingerprint !== fingerprintOf(project, latest ? latest.id : 0);
}

/** 契约输出（/projects/:id/health-check/latest；字段只增不改名，前端卡片据此渲染） */
async function present(row, project) {
  if (!row) return null;
  const r = parseResult(row);
  const actions = await ActionItem.findAll({ where: markScoped({ source_type: 'health_check', source_id: row.id }), attributes: ['id', 'status', 'title'], raw: true }).catch(() => []);
  const adopted = r.adopted && typeof r.adopted === 'object' ? r.adopted : {};
  return {
    id: row.id,
    project_id: row.project_id,
    created_at: row.created_at,
    model: row.model,
    generated_by: row.generated_by,
    trigger: row.trigger,
    confidence: ['高', '中', '低'].includes(row.confidence) ? row.confidence : '低',
    root_cause: r.root_cause || '',
    followthrough: {
      last_next_action: r.followthrough?.last_next_action ?? null,
      fulfilled: r.followthrough?.fulfilled === true || r.followthrough?.fulfilled === false ? r.followthrough.fulfilled : null,
      note: r.followthrough?.note || '',
    },
    extension: {
      next_steps: r.extension?.next_steps || [],
      knock_on: r.extension?.knock_on || [],
      dependencies: r.extension?.dependencies || [],
      risks: r.extension?.risks || [],
    },
    gap_contribution: {
      amount_wan: Number.isFinite(Number(r.gap_contribution?.amount_wan)) && r.gap_contribution?.amount_wan !== null ? Number(r.gap_contribution.amount_wan) : null,
      note: r.gap_contribution?.note || '',
    },
    suggestions: (r.suggestions || []).map((s, i) => ({
      title: s.title,
      owner_user_id: s.owner_user_id ?? null,
      owner_name: s.owner_name ?? null,
      due_date: s.due_date ?? null,
      action_item_id: adopted[i] || null,
    })),
    feedback: row.feedback === 'useful' || row.feedback === 'not_useful' ? row.feedback : null,
    stale: await isStale(row, project),
    action_items: actions,
  };
}

async function latestFor(project) {
  const row = await ProjectHealthCheck.findOne({ where: { project_id: project.id }, order: [['created_at', 'DESC'], ['id', 'DESC']] });
  return present(row, project);
}

async function usedToday(userId) {
  const start = new Date(`${todayString()}T00:00:00+08:00`);
  return ProjectHealthCheck.count({ where: { user_id: userId, trigger: { [Op.ne]: 'cron' }, created_at: { [Op.gte]: start } } });
}

/**
 * 手动/Agent 触发：带每日上限与项目级互斥。
 * @returns {{ok:true, data}|{ok:false, status:number, message:string}}
 */
async function runForUser(project, { scope, user, trigger = 'manual' }) {
  if (inFlight.has(project.id)) return { ok: false, status: 409, message: '这个项目正在体检，稍等片刻再看结果' };
  const used = await usedToday(user.id);
  if (used >= DAILY_LIMIT) return { ok: false, status: 429, message: `今天的体检次数已用完（每人每日 ${DAILY_LIMIT} 次），明天再试` };
  inFlight.add(project.id);
  try {
    const row = await runCheck(project, { scope, userId: user.id, trigger });
    return { ok: true, data: await present(row, project) };
  } finally {
    inFlight.delete(project.id);
  }
}

async function recordFeedback(row, { userId, useful }) {
  const rating = useful ? 'useful' : 'not_useful';
  await AiFeedback.create({ user_id: userId, target_type: 'project_health_check', target_id: row.id, rating });
  await row.update({ feedback: rating, feedback_by: userId, feedback_at: new Date() });
  return row;
}

/**
 * 把第 index 条建议转成行动项（同一条只转一次，重复调用返回已有行动项）。
 * owner 校验与商机采纳同口径：self 只能派给自己；department 只能派本部门；all 不限。
 */
async function adoptSuggestion(row, project, { index, req }) {
  const r = parseResult(row);
  const s = (r.suggestions || [])[index];
  if (!s) return { ok: false, status: 400, message: '建议不存在' };
  const adopted = r.adopted && typeof r.adopted === 'object' ? r.adopted : {};
  if (adopted[index]) {
    const existing = await ActionItem.findOne({ where: markScoped({ id: adopted[index] }) });
    if (existing) return { ok: true, data: existing, existed: true };
  }
  const ownerId = Number(s.owner_user_id) || Number(project.owner_user_id) || req.user.id;
  let owner = await User.findByPk(ownerId, { attributes: ['id', 'dept_id', 'status'] });
  const scopeType = req.dataScope?.type || req.access?.dataScopeType;
  const allowed = (u) => u && u.status === 'active'
    && (scopeType === 'all' || (scopeType === 'department' && u.dept_id === req.user.dept_id) || (scopeType === 'self' && u.id === req.user.id));
  if (!allowed(owner)) owner = await User.findByPk(req.user.id, { attributes: ['id', 'dept_id', 'status'] });
  if (!allowed(owner)) return { ok: false, status: 403, message: '当前范围无法指派负责人' };
  const today = todayString();
  const due = s.due_date && normalizeDate(s.due_date) && s.due_date >= today ? s.due_date : addDays(today, 7);
  const item = await ActionItem.create({
    title: String(s.title).slice(0, 200),
    description: [`来自项目体检 #${row.id}（${project.name}）`, r.root_cause ? `根因：${r.root_cause}` : ''].filter(Boolean).join('\n'),
    owner_id: owner.id,
    priority: row.confidence === '高' ? 'high' : 'medium',
    status: 'pending',
    due_date: due,
    source_type: 'health_check',
    source_id: row.id,
    created_by_ai: true,
    confirmed_by_user: true,
    created_by: req.user.id,
    updated_by: req.user.id,
  });
  adopted[index] = item.id;
  await row.update({ result_json: JSON.stringify({ ...r, adopted }) });
  return { ok: true, data: item };
}

/**
 * 周一 08:30 批量：当期未完成项目里的风险/阻塞/停滞（7 天未更新）项目必检；
 * 其余进行中/合作中、且 14 天内没体检过的项目补检，总数不超过 BATCH_MAX。
 */
async function runWeeklyBatch({ now = new Date(), max = BATCH_MAX } = {}) {
  const { quarter, year } = periodAt(now);
  const staleBefore = moment(now).subtract(STALE_DAYS, 'days').toDate();
  const scope = { type: 'all' }; // 定时体检与下游分析共用系统范围
  const base = inProjectPeriod({ ...projectWhere(scope), status: { [Op.ne]: '完成' } }, quarter, year);
  const risky = await Project.findAll({
    where: { ...base, [Op.or]: [{ status: { [Op.in]: ['风险', '阻塞中'] } }, { updated_at: { [Op.lt]: staleBefore } }] },
    order: [['id', 'ASC']],
  });
  const projects = risky.slice(0, max);
  if (projects.length < max) {
    const recent = await ProjectHealthCheck.findAll({
      where: { created_at: { [Op.gte]: moment(now).subtract(REFRESH_DAYS, 'days').toDate() } },
      attributes: ['project_id'], group: ['project_id'], raw: true,
    });
    const checked = recent.map((r) => Number(r.project_id)).concat(projects.map((p) => p.id), [-1]);
    const rest = await Project.findAll({
      where: { ...base, status: { [Op.in]: ['进行中', '合作中'] }, id: { [Op.notIn]: checked } },
      order: [['updated_at', 'ASC']],
      limit: max - projects.length,
    });
    projects.push(...rest);
  }
  const forecastCache = new Map();
  const stats = { total: projects.length, risky: Math.min(risky.length, max), ok: 0, ai: 0, failed: 0 };
  for (const p of projects) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const row = await runCheck(p, { scope, userId: null, trigger: 'cron', forecastCache });
      stats.ok += 1;
      if (row.generated_by === 'ai') stats.ai += 1;
    } catch (e) {
      stats.failed += 1;
      console.error(`[项目体检] 批量 项目 ${p.id} 失败:`, e.message);
    }
  }
  console.log(`[项目体检] 周一批量完成：${stats.ok}/${stats.total}（风险/停滞 ${stats.risky}，AI ${stats.ai}，失败 ${stats.failed}）`);
  return stats;
}

module.exports = {
  runCheck, runForUser, latestFor, present, recordFeedback, adoptSuggestion, runWeeklyBatch,
  DAILY_LIMIT,
  deptKpiContext,
  _internal: { ruleCheck, lastNextActionOf, candidateOwners, buildInputs, fingerprintOf, isStale, SYSTEM_PROMPT, inFlight },
};
