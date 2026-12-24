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
const { contextNumbers, groundNumber } = require('../ai/utils/numberGrounding');
const { writeTx } = require('../utils/writeTx');
const { todayString, addDays } = require('../utils/businessDate');
const { periodAt, inProjectPeriod } = require('../utils/projectPeriod');

const DAILY_LIMIT = Math.max(1, Number(process.env.HEALTH_CHECK_DAILY_LIMIT_PER_USER || 10));
const STALE_DAYS = 7;
const REFRESH_DAYS = 14;                                 // 14 天内体检过的不重复体检
const BATCH_MAX = Math.max(1, Number(process.env.HEALTH_CHECK_BATCH_MAX || 15)); // 周一批量上限
const BATCH_DEADLINE_MS = 20 * 60 * 1000;                     // 批量总时限：思考模型串行调用，20 分钟内收口（09:20 商机巡查前结束）
const CIRCUIT_BREAKER_FAILS = 2;                            // 连续 2 个项目 LLM 失败后，余下项目直接走规则版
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
  const rows = await User.findAll({ where, attributes: [...require('../utils/recipientEligibility').USER_ATTRS], order: [['id', 'ASC']], limit: 40, raw: true });
  // 候选必须是读得到行动项的内部账号（渠道账号、ASO / CPS 专项账号读不到）
  const { canReceive } = require('../utils/recipientEligibility');
  return rows.filter((u) => canReceive(u)).slice(0, 20).map((u) => ({ id: u.id, name: u.name, role: u.role }));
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
  return {
    ids: rows.map((r) => Number(r.id)),
    list: (await withProjectCycles(rows)).map((p) => ({ name: p.name, type: p.type, status: p.status, ...projectReportFields(p), progress_pct: p.management_mode === 'continuous' ? null : p.progress_pct, goal: clip(p.goal, 80), next_action: clip(p.next_action, 60) })),
  };
}

async function buildInputs(project, scope, opts = {}) {
  [project] = await withProjectCycles([project]);
  const logs = await ProjectUpdateLog.findAll({ where: { project_id: project.id }, order: [['update_date', 'DESC'], ['id', 'DESC']], limit: 30, raw: true });
  logs.reverse(); // 时间正序
  const dept = await Department.findByPk(project.dept_id, { attributes: ['name'], raw: true }).catch(() => null);
  const owners = await candidateOwners(project, scope);
  // 定时批量（系统范围）体检的读者是「能看见这个项目的人」，可能只是项目负责人本人：
  // 不喂相似项目，结论里就不会出现别人项目的内容，读的时候也不用再按范围筛掉
  const [kpi, similar] = await Promise.all([
    deptKpiContext(project, opts.forecastCache, { includeForecast: ['all', 'department'].includes(scope?.type) }),
    opts.noSimilar ? { ids: [], list: [] } : similarProjects(project, scope),
  ]);
  const lastNextAction = lastNextActionOf(logs, project);
  return {
    logs, owners, lastNextAction, contextIds: [Number(project.id), ...similar.ids],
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
      similar_projects: similar.list,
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
async function runCheck(project, { scope, userId = null, trigger = 'manual', forecastCache = null, forceRule = false } = {}) {
  const inputs = await buildInputs(project, scope, { forecastCache, noSimilar: trigger === 'cron' });
  const llm = require('../ai/services/aiLLMProvider');
  let result = null;
  let model = 'rule';
  if (llm.isAvailable() && !forceRule) {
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
        // 数字落地校验：输入里找不到的数字所在句删除，模型自己算的金额不会落库成「系统事实」
        groundNumbers: true,
      };
      let servedModel = null;
      callOpts.onServed = (m) => { servedModel = m; };
      result = await llm.chatJSON(callOpts);
      if (result) model = servedModel || thinkingModel;
    } catch (e) {
      console.error(`[项目体检] 项目 ${project.id} LLM 失败，降级规则版:`, e.message);
      result = null;
    }
  }
  if (result) {
    // 截止日不得早于今天（模型偶尔给过去日期）
    const today = todayString();
    result.suggestions = result.suggestions.map((s) => ({ ...s, due_date: s.due_date && s.due_date >= today ? s.due_date : null }));
    // 结构化金额不在文本核验范围内（groundStructured 只处理字符串）：输入里找不到依据就置空，不落库成「系统事实」
    const amount = result.gap_contribution && result.gap_contribution.amount_wan;
    if (amount != null) {
      const ctx = contextNumbers(JSON.stringify(inputs.payload));
      const fact = { value: Math.abs(Number(amount)), decimals: 1, unit: '万' };
      if (!Number.isFinite(fact.value) || !groundNumber(fact, ctx)) {
        result.gap_contribution = { ...result.gap_contribution, amount_wan: null, note: `${result.gap_contribution.note || ''}（模型给的金额在输入里找不到依据，未采纳）`.trim() };
      }
    }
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
    result_json: JSON.stringify({
      ...final, adopted: {},
      // 推理时喂进去的相似项目：读的时候按调用人范围复核，避免全范围体检把别的部门项目的内容带给受限账号
      context_project_ids: inputs.contextIds,
      project_snapshot: { ...inputs.payload.project, progress_pct: project.management_mode === 'continuous' ? null : project.progress_pct, status: project.status },
    }),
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

/**
 * 契约输出（/projects/:id/health-check/latest；字段只增不改名，前端卡片据此渲染）
 * scope 非全范围时：推理用到的项目必须全部在范围内，否则整条不可见（返回 null）。
 */
/** 调用人范围内可见的行动项 id；null = 全范围不过滤 */
async function visibleActionIds(scope) {
  if (!scope || scope.type === 'all') return null;
  const { scopedWhere, requestScope } = require('../utils/scopeWhere');
  const s = requestScope({ dataScope: scope, user: { id: scope.userId, name: scope.userName } });
  if (s.type === 'department') {
    const users = await User.findAll({ where: { dept_id: s.deptId }, attributes: ['id'], raw: true });
    s.deptUserIds = users.map((u) => u.id);
  }
  const rows = await ActionItem.findAll({ where: scopedWhere('action_item', s), attributes: ['id'], raw: true });
  return new Set(rows.map((x) => Number(x.id)));
}

async function present(row, project, scope = null) {
  if (!row) return null;
  if (scope && scope.type !== 'all' && !await contextVisible(parseResult(row), scope, row.generated_by)) return null;
  const r = parseResult(row);
  const allActions = await ActionItem.findAll({ where: markScoped({ source_type: 'health_check', source_id: row.id }), attributes: ['id', 'status', 'title'], raw: true }).catch(() => []);
  // 关联行动项按调用人自己的范围过滤：看得到体检不代表看得到派给别人的行动项
  const visibleIds = await visibleActionIds(scope);
  const actions = visibleIds ? allActions.filter((a) => visibleIds.has(Number(a.id))) : allActions;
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
      action_item_id: adopted[i] && (!visibleIds || visibleIds.has(Number(adopted[i]))) ? adopted[i] : null,
    })),
    feedback: row.feedback === 'useful' || row.feedback === 'not_useful' ? row.feedback : null,
    stale: await isStale(row, project),
    action_items: actions,
  };
}

/** 调用人范围内可见的项目 id 集合 */
async function allowedProjectIdSet(scope) {
  const { scopedWhere } = require('../utils/scopeWhere');
  const rows = await Project.findAll({ where: scopedWhere('project', scope), attributes: ['id'], raw: true });
  return new Set(rows.map((p) => Number(p.id)));
}

/**
 * 体检推理用到的项目是否全部在 allowed 集合里。
 * 没记来源的旧 AI 体检可能引用了别人的项目（当时喂了全公司相似项目）：对受限账号一律不给。
 * 规则版体检不喂相似项目，没有跨项目内容，老记录照常可读。
 */
function contextVisibleIn(result, allowed, generatedBy = 'ai') {
  const ids = result.context_project_ids;
  if (!Array.isArray(ids) || !ids.length) return generatedBy !== 'ai';
  return ids.every((id) => allowed.has(Number(id)));
}

/** 这条体检记录对某个范围是否可读（推理用到的项目是否全部在范围内） */
async function readable(row, scope) {
  if (!scope || scope.type === 'all') return true;
  return contextVisible(parseResult(row), scope, row.generated_by);
}

async function contextVisible(result, scope, generatedBy = 'ai') {
  return contextVisibleIn(result, await allowedProjectIdSet(scope), generatedBy);
}

/** 最近一次体检：最新那条若引用了范围外项目，退回到更早一条可见的 */
async function latestFor(project, scope = null) {
  const rows = await ProjectHealthCheck.findAll({ where: { project_id: project.id }, order: [['created_at', 'DESC'], ['id', 'DESC']], limit: 20 });
  const allowed = scope && scope.type !== 'all' ? await allowedProjectIdSet(scope) : null;
  for (const row of rows) {
    if (allowed && !contextVisibleIn(parseResult(row), allowed, row.generated_by)) continue;
    return present(row, project, scope); // 带上范围：关联行动项按调用人可见性过滤
  }
  return null;
}

// 额度预占：同一用户同一时刻只允许一次体检在跑；已落库的次数照算（重启后从库里补算）
const quotaHolds = new Map(); // userId → { day, pending }
async function reserveQuota(userId) {
  const day = todayString();
  const hold = quotaHolds.get(userId);
  if (hold && hold.day === day && hold.pending > 0) return false;
  if ((await usedToday(userId)) >= DAILY_LIMIT) return false;
  quotaHolds.set(userId, { day, pending: 1 });
  return true;
}
function releaseQuota(userId) {
  const hold = quotaHolds.get(userId);
  if (hold) hold.pending = 0;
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
  // 先占项目锁；额度按用户预占：同一用户并发请求不同项目也不能突破每日上限
  inFlight.add(project.id);
  let quota = false;
  try {
    quota = await reserveQuota(user.id);
    if (!quota) return { ok: false, status: 429, message: `今天的体检次数已用完（每人每日 ${DAILY_LIMIT} 次），明天再试` };
    const row = await runCheck(project, { scope, userId: user.id, trigger });
    return { ok: true, data: await present(row, project, scope) };
  } finally {
    inFlight.delete(project.id);
    if (quota) releaseQuota(user.id);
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
    if (!existing) return { ok: false, status: 404, message: '行动项不存在' };
    if (!req.dataScope || !req.dataScope.type) return { ok: false, status: 403, message: '数据范围未初始化' };
    const visible = await visibleActionIds(req.dataScope);
    if (visible && !visible.has(Number(existing.id))) return { ok: false, status: 403, message: '无权查看该行动项' };
    return { ok: true, data: existing, existed: true };
  }
  const ownerId = Number(s.owner_user_id) || Number(project.owner_user_id) || req.user.id;
  const { USER_ATTRS, canReceive } = require('../utils/recipientEligibility');
  let owner = await User.findByPk(ownerId, { attributes: USER_ATTRS });
  const scopeType = req.dataScope?.type || req.access?.dataScopeType;
  // 接收者要在操作者范围内、在职，且自己读得到行动项（渠道账号 / 专项账号不能被指派）
  const allowed = (u) => !!u && canReceive(u.toJSON())
    && (scopeType === 'all' || (scopeType === 'department' && u.dept_id === req.user.dept_id) || (scopeType === 'self' && u.id === req.user.id));
  if (!allowed(owner)) owner = await User.findByPk(req.user.id, { attributes: USER_ATTRS });
  if (!allowed(owner)) return { ok: false, status: 403, message: '当前范围无法指派负责人' };
  if (!await require('./actionSourceService').canReadActionSource(owner, { source_type: 'health_check' }, row)) {
    return { ok: false, status: 403, message: '负责人无权查看体检引用的项目' };
  }
  const today = todayString();
  const due = s.due_date && normalizeDate(s.due_date) && s.due_date >= today ? s.due_date : addDays(today, 7);
  // 认领 + 建行动项 + 回写映射放同一事务：并发采纳只有一个成功，不会留下孤立行动项
  try {
    const out = await writeTx(async (t) => {
      const fresh = await ProjectHealthCheck.findOne({ where: { id: row.id }, transaction: t, lock: t.LOCK.UPDATE });
      if (!fresh) return { missing: true };
      const fr = parseResult(fresh);
      const fadopted = fr.adopted && typeof fr.adopted === 'object' ? fr.adopted : {};
      if (fadopted[index]) {
        const ex = await ActionItem.findOne({ where: { id: fadopted[index] }, transaction: t });
        if (ex) return { existing: ex };
      }
      const created = await ActionItem.create({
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
      }, { transaction: t });
      fadopted[index] = created.id;
      await fresh.update({ result_json: JSON.stringify({ ...fr, adopted: fadopted }) }, { transaction: t });
      return { created };
    });
    if (out.missing) return { ok: false, status: 404, message: '体检记录不存在' };
    if (out.existing) return { ok: true, data: out.existing, existed: true };
    return { ok: true, data: out.created };
  } catch (e) {
    console.error('[项目体检] 采纳建议失败:', e.message);
    return { ok: false, status: 500, message: '采纳失败，请稍后重试' };
  }
}

/**
 * 周一 08:30 批量：当期未完成项目里的风险/阻塞/停滞（7 天未更新）项目必检；
 * 其余进行中/合作中、且 14 天内没体检过的项目补检，总数不超过 BATCH_MAX。
 */
async function runWeeklyBatch({ now = new Date(), max = BATCH_MAX } = {}) {
  const { quarter, year } = periodAt(now);
  const staleBefore = moment(now).subtract(STALE_DAYS, 'days').toDate();
  const scope = { type: 'all' }; // 定时体检与下游分析共用系统范围
  const base = inProjectPeriod({ ...projectWhere(scope), status: { [Op.ne]: '完成' } }, quarter, year, now);
  // 风险 / 阻塞优先，其次是停滞项目；都按「最久没更新」排，不再按 id 固定截断（低 id 的老项目不会长期饿死新风险项目）
  const riskBlocked = await Project.findAll({
    where: { ...base, status: { [Op.in]: ['风险', '阻塞中'] } }, order: [['updated_at', 'ASC'], ['id', 'ASC']],
  });
  const stale = await Project.findAll({
    where: { ...base, status: { [Op.notIn]: ['风险', '阻塞中'] }, updated_at: { [Op.lt]: staleBefore } },
    order: [['updated_at', 'ASC'], ['id', 'ASC']],
  });
  const deadline = Date.now() + BATCH_DEADLINE_MS;
  const candidates = [...riskBlocked, ...stale];
  // 近 7 天内的批量 AI 体检之后项目与日志都没变过的，本周不重复体检（输入一样，结论不会变）。
  // 只看近 7 天的定时 AI 记录：更早的已过期要刷新；规则版与手动体检（含相似项目）不算。
  const candidateIds = candidates.map((p) => Number(p.id)).concat([-1]);
  const logRows = await ProjectUpdateLog.findAll({
    where: { project_id: { [Op.in]: candidateIds } }, attributes: ['project_id', 'update_date', 'id'], order: [['update_date', 'DESC'], ['id', 'DESC']], raw: true,
  });
  const lastLog = new Map();
  for (const r of logRows) if (!lastLog.has(Number(r.project_id))) lastLog.set(Number(r.project_id), Number(r.id));
  const checkRows = await ProjectHealthCheck.findAll({
    where: { project_id: { [Op.in]: candidateIds }, trigger: 'cron', generated_by: 'ai', created_at: { [Op.gte]: moment(now).subtract(STALE_DAYS, 'days').toDate() } },
    attributes: ['project_id', 'input_fingerprint'], order: [['created_at', 'DESC'], ['id', 'DESC']], raw: true,
  });
  const lastFp = new Map();
  for (const r of checkRows) if (!lastFp.has(Number(r.project_id))) lastFp.set(Number(r.project_id), r.input_fingerprint);
  const unchanged = (p) => lastFp.has(Number(p.id)) && lastFp.get(Number(p.id)) === fingerprintOf(p, lastLog.get(Number(p.id)) || 0);

  const projects = [];
  const skippedUnchanged = [];
  let unchangedSkipped = 0;
  for (const p of candidates) {
    if (projects.length >= max) break;
    if (unchanged(p)) { unchangedSkipped += 1; skippedUnchanged.push(Number(p.id)); continue; }
    projects.push(p);
  }
  const riskyCount = projects.length;
  if (projects.length < max) {
    const recent = await ProjectHealthCheck.findAll({
      where: { created_at: { [Op.gte]: moment(now).subtract(REFRESH_DAYS, 'days').toDate() } },
      attributes: ['project_id'], group: ['project_id'], raw: true,
    });
    const checked = recent.map((r) => Number(r.project_id)).concat(projects.map((p) => p.id), skippedUnchanged, [-1]);
    const rest = await Project.findAll({
      where: { ...base, status: { [Op.in]: ['进行中', '合作中'] }, id: { [Op.notIn]: checked } },
      order: [['updated_at', 'ASC']],
      limit: max - projects.length,
    });
    projects.push(...rest);
  }
  const forecastCache = new Map();
  const stats = { total: projects.length, risky: riskyCount, ok: 0, ai: 0, failed: 0, skipped: 0, unchanged_skipped: unchangedSkipped };
  let consecutiveFails = 0;
  for (let i = 0; i < projects.length; i += 1) {
    const p = projects[i];
    if (Date.now() > deadline) {
      stats.skipped += projects.length - i;
      console.warn(`[项目体检] 批量超过 ${BATCH_DEADLINE_MS / 60000} 分钟，剩余 ${stats.skipped} 个项目留待下次`);
      break;
    }
    if (inFlight.has(p.id)) { stats.skipped += 1; continue; } // 手动体检正在进行，不重复跑
    inFlight.add(p.id);
    try {
      // 连续失败熔断：网关 / 模型出问题时，余下项目直接走规则版，不让整批卡住
      // eslint-disable-next-line no-await-in-loop
      // 剩余时间不够一次思考模型调用（超时下限 90s）时直接走规则版，保证整批按时收口
      const row = await runCheck(p, { scope, userId: null, trigger: 'cron', forecastCache, forceRule: consecutiveFails >= CIRCUIT_BREAKER_FAILS || deadline - Date.now() < 120000 });
      stats.ok += 1;
      if (row.generated_by === 'ai') { stats.ai += 1; consecutiveFails = 0; } else if (llmAvailable()) consecutiveFails += 1;
    } catch (e) {
      stats.failed += 1;
      consecutiveFails += 1;
      console.error(`[项目体检] 批量 项目 ${p.id} 失败:`, e.message);
    } finally {
      inFlight.delete(p.id);
    }
  }
  console.log(`[项目体检] 周一批量完成：${stats.ok}/${stats.total}（风险/停滞 ${stats.risky}，AI ${stats.ai}，失败 ${stats.failed}，未跳过 ${stats.skipped}，无变更跳过 ${stats.unchanged_skipped}）`);
  // 一个都没处理成功：抛错让调度器记 failed 并重试，不能静默记成 done
  if (stats.total > 0 && stats.ok === 0) throw new Error(`项目体检批量全部失败（${stats.failed} 个）`);
  return stats;
}

function llmAvailable() {
  try { return require('../ai/services/aiLLMProvider').isAvailable(); } catch (_) { return false; }
}

module.exports = {
  runCheck, runForUser, latestFor, present, recordFeedback, adoptSuggestion, runWeeklyBatch, contextVisible, readable, allowedProjectIdSet, contextVisibleIn,
  DAILY_LIMIT,
  deptKpiContext,
  _internal: { ruleCheck, lastNextActionOf, candidateOwners, buildInputs, fingerprintOf, isStale, SYSTEM_PROMPT, inFlight },
};
