/**
 * 商机雷达（一期）：把一项重点工作变成一次多源搜索，产出落进 project_opportunities 台账。
 * ------------------------------------------------------------------
 * 四个来源，任一失败只记进 errors、不影响其余：
 *   · web      联网检索（webSearchAdapter，未配置即跳过）→ LLM 提炼 → 依据校验
 *   · compass  商机罗盘最近一次方向验证（只读缓存，不发起新扫描）
 *   · internal 延展机会（aiOpportunityService，读自家项目文本）
 *   · intel    CPS 情报台账里与项目相关的近期情报
 *
 * 诚实规则（与全系统一致）：
 *   · 联网来源每条必须带 url + 依据原文，且依据必须是候选摘要/标题的子串，否则丢弃——
 *     这是防 LLM 编造合作方与数据的硬门，不靠提示词自觉；
 *   · 外部网页内容只作为材料进入提示词，输出必须是结构化 JSON，这里不会据此触发任何写操作；
 *   · 去重按 (project_id, dedupe_hash)，同一来源链接（无链接时按标题）只进一次。
 */
const crypto = require('crypto');
const { Op } = require('sequelize');
const { Project, Department, ProjectOpportunity, CpsIntelFeed } = require('../models');
const llmProvider = require('../ai/services/aiLLMProvider');
const aiOpportunityService = require('../ai/services/aiOpportunityService');
const { createCacheKey, getCached } = require('./aiCacheService');
const webSearch = require('./search/webSearchAdapter');
const { projectWhere } = require('../utils/projectAnalysisScope');
const { todayString } = require('../utils/businessDate');
const { normalizeOpportunityRadar } = require('../ai/utils/aiSchemas');

const TYPES = ['partner', 'channel', 'budget', 'policy', 'rival'];
const CONF = ['low', 'medium', 'high'];
const DAILY_LIMIT = Math.max(1, Number(process.env.SEARCH_DAILY_LIMIT_PER_USER || 20));

const SYSTEM_PROMPT = `你是网易有道增长团队的商务分析助手。我会给你一项重点工作的信息，以及一组联网检索到的网页摘要（每条有编号、标题、链接、摘要）。
任务：从这些摘要里找出对这项工作**具体可执行**的商机线索。
严格要求：
1. 每条线索必须指定来源编号 ref（只能用我给的编号），并给出 quote：从该条摘要或标题里**原样摘录**的一句话（不许改写、不许拼接）。摘录不到就不要写这条。
2. 线索类型 type 只能是：partner（合作方线索）/ channel（渠道机会）/ budget（预算与招标）/ policy（政策与平台规则）/ rival（竞品动作）。
3. action 要具体到"第一步做什么"，不要写"加强合作""持续关注"这类空话。
4. confidence：high（依据直接且可立即行动）/ medium（方向成立但需核实）/ low（仅为线索）。
5. 与这项工作无关的、纯营销软文、无法落到动作的，一律不要。宁缺毋滥，最多 6 条。
只输出 JSON：{"opportunities":[{"ref":1,"type":"channel","title":"一句话商机","quote":"原样摘录","action":"第一步","confidence":"medium"}],"note":"没有可用线索时说明原因"}`;

const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
const isHttp = (u) => /^https?:\/\/\S+$/i.test(String(u || '').trim());
function dedupeHash(row) {
  if (row.source_type === 'internal') {
    // Broader/unknown historical context must not occupy a newly authorized result's slot.
    // Keep existing rows untouched; retries with the same source set remain idempotent.
    const context = Array.isArray(row.context_project_ids)
      ? [...new Set(row.context_project_ids)].sort((a, b) => a - b) : null;
    return crypto.createHash('sha256').update(JSON.stringify({ version: 2, source: 'internal', title: norm(row.title), context })).digest('hex');
  }
  const key = isHttp(row.source_url) ? norm(row.source_url).replace(/[#?].*$/, '') : `${row.source_type}:${norm(row.title)}`;
  return crypto.createHash('sha256').update(key).digest('hex');
}

/** 项目 → 检索词：名称 + 类型 + 目标里的关键片段（去掉纯数字与标点，最多 120 字） */
/**
 * 商机雷达二期：按类别分别检索（合作方 / 渠道 / 政策 / 竞品），不再把名称+类型+目标拼成一条长查询——
 * 长查询在检索引擎里等于「全都要」，返回的多是泛泛的行业稿。每类一条短查询，结果带类别标签再合并去重。
 */
// 允许外发的公开类别（服务端维护）：项目类型是自由文本，只有落在这张表里才拼检索词
const PUBLIC_TYPES = new Set(['渠道合作', '运营优化', '新客拓展', '产品迭代', '品牌合作', '增长活动', '内容运营', '用户增长', '数据分析', '市场推广']);

function buildQueries(project) {
  // 检索词只由公开的项目类别构成：项目名、目标、进展都是内部信息，不能发给外部检索服务
  // （适配层出网前还会再过一遍内部名称词表，命中即拒绝）。类别不在白名单或为「其他」时不做联网检索。
  const type = String(project.type || '').trim();
  if (!PUBLIC_TYPES.has(type)) return [];
  const subject = type;
  return [
    { category: 'partner', label: '合作方', q: `${subject} 合作 签约 合作方` },
    { category: 'channel', label: '渠道', q: `${subject} 渠道 投放 推广` },
    { category: 'policy', label: '政策', q: `${subject} 政策 平台规则 通知` },
    { category: 'rival', label: '竞品', q: `${subject} 竞品 同类产品 动态` },
  ];
}

const SEARCH_DAYS = Math.max(1, Number(process.env.SEARCH_TIME_RANGE_DAYS || 30));

/** 简单的每人每日次数上限（进程内计数；重启清零，一期够用） */
const dayCounts = new Map();
function checkDailyLimit(userId) {
  const day = todayString();
  const cur = dayCounts.get(userId);
  const n = cur && cur.day === day ? cur.count : 0;
  if (n >= DAILY_LIMIT) return { ok: false, remaining: 0 };
  dayCounts.set(userId, { day, count: n + 1 });
  return { ok: true, remaining: DAILY_LIMIT - n - 1 };
}

/** 联网来源：检索 → 提炼 → 依据校验（quote 必须是候选摘要/标题的子串，ref 必须存在） */
async function collectWeb(project, user, out, deadline = Infinity) {
  if (!webSearch.isConfigured()) { out.sources.web = 'not_configured'; return []; }
  if (Date.now() >= deadline) { out.sources.web = 0; return []; } // 整批时间用尽：不再发起外部检索
  const queries = buildQueries(project);
  if (!queries.length) { out.sources.web = 0; return []; }
  // 分类别检索（二期）：每类一条短查询 + 时间窗（默认近 30 天），合并后按链接去重，最多 12 条进提炼
  const merged = [];
  const seen = new Set();
  for (const qy of queries) {
    let rows = [];
    try {
      // eslint-disable-next-line no-await-in-loop
      rows = await webSearch.search(qy.q, { days: SEARCH_DAYS, maxResults: 5, timeoutMs: 8000, budgetMs: Math.max(2000, Math.min(15000, deadline - Date.now())) });
    } catch (e) {
      out.errors.push(`web(${qy.label})：${e.message || e.code || '失败'}`);
      continue;
    }
    for (const r of rows) {
      if (seen.has(r.url)) continue;
      seen.add(r.url);
      merged.push({ ...r, category: qy.label });
    }
  }
  const results = merged.slice(0, 12);
  out.sources.web = results.length;
  out.query = queries.map((x) => `${x.label}：${x.q}`).join(' | ');
  if (!results.length) return [];
  const listing = results.map((r, i) => `[${i + 1}] 类别：${r.category}\n标题：${r.title}\n链接：${r.url}\n摘要：${r.snippet}`).join('\n\n');
  const userPrompt = `【重点工作】\n名称：${project.name}\n类型：${project.type || ''}\n目标：${project.goal || ''}\n最新进展：${(project.weekly_progress || '').slice(0, 300)}\n\n【联网检索结果】\n${listing}\n\n请按要求提炼商机线索。`;
  const parsed = await llmProvider.chatJSON({ systemPrompt: SYSTEM_PROMPT, userPrompt, user, taskType: 'opportunity_radar', maxTokens: 2000, responseFormat: false, reasoningEffort: 'none', fallback: { opportunities: [] }, normalize: normalizeOpportunityRadar });
  const rows = [];
  for (const o of (parsed && Array.isArray(parsed.opportunities) ? parsed.opportunities : []).slice(0, 8)) {
    const ref = results[Number(o.ref) - 1];
    if (!ref || !o.title || !o.quote) { out.dropped += 1; continue; }
    const q = norm(o.quote);
    if (q.length < 4 || !(norm(ref.snippet).includes(q) || norm(ref.title).includes(q))) { out.dropped += 1; continue; }
    rows.push({
      opportunity_type: TYPES.includes(o.type) ? o.type : 'partner',
      source_type: 'web',
      title: String(o.title).slice(0, 255),
      summary: null,
      evidence_quote: String(o.quote).slice(0, 1000),
      source_url: ref.url,
      source_title: ref.title,
      action: o.action ? String(o.action).slice(0, 500) : null,
      confidence: CONF.includes(o.confidence) ? o.confidence : 'medium',
    });
  }
  return rows;
}

/** 罗盘：只读最近一次已完成扫描的缓存，折成一条「方向验证」 */
async function collectCompass(project, out) {
  const last = await getCached(createCacheKey('compass_task', { projectId: project.id }));
  if (!last?.taskId) { out.sources.compass = 0; return []; }
  const task = await getCached(createCacheKey('compass_result', { taskId: last.taskId }));
  const a = task?.analysis;
  if (!a) { out.sources.compass = 0; return []; }
  out.sources.compass = 1;
  const score = a.score != null ? `${Math.round(a.score)} 分` : '';
  const dims = (a.scoreDimensions || []).filter((d) => d.value != null).map((d) => `${d.name} ${Math.round(d.value)}`).join(' · ');
  const base = (process.env.COMPASS_URL || '').replace(/\/+$/, '');
  return [{
    opportunity_type: 'direction', source_type: 'compass',
    title: `方向验证：${a.briefing?.headline || project.name}${score ? ` · ${score}` : ''}`.slice(0, 255),
    summary: a.briefing?.summary || null,
    evidence_quote: dims || null,
    source_url: base && isHttp(base) ? base : null,
    source_title: '商机罗盘',
    action: a.briefing?.nextStep || null,
    confidence: /high|高/.test(String(a.confidence || '')) ? 'high' : /low|低/.test(String(a.confidence || '')) ? 'low' : 'medium',
  }];
}

/** 延展机会：读自家项目文本（四类推理），每条已自带依据 */
async function collectInternal(project, scope, out) {
  const r = await aiOpportunityService.suggestOpportunities(project.id, scope);
  if (!r.ok) { out.sources.internal = 0; out.errors.push(`延展机会：${r.message}`); return []; }
  const list = r.opportunities || [];
  out.sources.internal = list.length;
  let related = [];
  const names = [...new Set(list.flatMap((o) => o.related_projects || []).filter(Boolean))];
  if (names.length) related = await Project.findAll({ where: { [Op.and]: [projectWhere(scope), { name: { [Op.in]: names }, id: { [Op.in]: r.context_project_ids || [project.id] } }] }, attributes: ['id', 'name'], raw: true });
  return list.map((o) => ({
    opportunity_type: 'internal', source_type: 'internal',
    title: String(o.title).slice(0, 255),
    summary: o.rationale ? String(o.rationale).slice(0, 1000) : null,
    evidence_quote: null, source_url: null, source_title: '延展机会（系统内项目文本）',
    action: o.action ? String(o.action).slice(0, 500) : null,
    confidence: CONF.includes(o.confidence) ? o.confidence : 'medium',
    related_project_id: related.find((p) => (o.related_projects || []).includes(p.name))?.id || null,
    context_project_ids: r.context_project_ids || [project.id],
  }));
}

/** CPS 情报台账：近 120 天里标题/正文提到项目名的情报 */
async function collectIntel(project, out) {
  const key = String(project.name || '').trim();
  if (key.length < 2) { out.sources.intel = 0; return []; }
  const since = new Date(Date.now() - 120 * 86400000);
  const rows = await CpsIntelFeed.findAll({
    where: { happened_at: { [Op.gte]: since }, [Op.or]: [{ title: { [Op.like]: `%${key}%` } }, { content: { [Op.like]: `%${key}%` } }] },
    order: [['happened_at', 'DESC']], limit: 5, raw: true,
  });
  out.sources.intel = rows.length;
  return rows.map((r) => ({
    opportunity_type: r.intel_type === 'policy' ? 'policy' : 'partner', source_type: 'intel',
    title: String(r.title).slice(0, 255),
    summary: r.content ? String(r.content).slice(0, 1000) : null,
    evidence_quote: null, source_url: isHttp(r.source_url) ? r.source_url : null, source_title: 'CPS 情报台账',
    action: null, confidence: r.impact_level === 'high' ? 'high' : 'medium',
  }));
}

/**
 * 对一项重点工作跑一次多源搜索并落库。
 * @returns {{ created, skipped, dropped, sources, errors, query, run_id }}
 */
const inFlight = new Set(); // 项目级互斥：定时巡查与手动搜索不并发跑同一个项目
// 定时巡查的系统身份：全范围 + 内部经营角色（与 cron 任务同一口径）
const SYSTEM_ACCESS = Object.freeze({ userId: null, role: 'system', permissions: ['*'], dataScopeType: 'all', cpsDataScopeType: 'all' });
const PATROL_MAX = 20;               // 周一巡查每轮最多 20 个项目（按最久没巡查优先）
const PATROL_DEADLINE_MS = 15 * 60 * 1000; // 15 分钟内收口，赶在 09:40 日报之前

async function searchForProject({ project, user, scope, access = null, skipWeb = false, deadline = Infinity }) {
  // 锁要在第一个 await 之前占住：否则两个并发请求都会通过检查
  if (inFlight.has(project.id)) { const e = new Error('这个项目正在搜商机，稍等片刻再试'); e.busy = true; throw e; }
  inFlight.add(project.id);
  try {
    const authorized = projectWhere(scope);
    const current = await Project.findOne({ where: { [Op.and]: [authorized, { id: project.id }] } });
    if (!current) { const err = new Error('项目不存在或无权分析'); err.scopeError = true; throw err; }
    // 配额在占锁、范围校验之后才扣：撞锁 409 与越权拒绝都不该白扣次数。系统巡查（user 为空）不占任何人的额度。
    let remaining = null;
    if (user && user.id) {
      const lim = checkDailyLimit(user.id);
      if (!lim.ok) { const e = new Error(`今天的商机搜索次数已用完（每人每日 ${DAILY_LIMIT} 次），明天再试`); e.dailyLimit = true; throw e; }
      remaining = lim.remaining;
    }
    const out = { created: 0, skipped: 0, dropped: 0, sources: {}, errors: [], errorCodes: [], query: null, run_id: crypto.randomBytes(8).toString('hex'), remaining };
    return await runSearch(current, user, scope, access, skipWeb, out, deadline);
  } finally {
    inFlight.delete(project.id);
  }
}

async function runSearch(project, user, scope, access, skipWeb, out, deadline) {
  // 四个来源并行（web 与 internal 各含一次 LLM 调用，串行实测 20s 上下；并行后取最慢的一路）。
  // 结果按固定顺序拼接，保证同一输入的入库顺序稳定。
  const step = async (name, fn) => {
    try { return await fn(); }
    catch (e) { out.sources[name] = out.sources[name] ?? 0; out.errors.push(`${name}：${e.message || e.code || '失败'}`); if (e && e.code) out.errorCodes.push(e.code); return []; }
  };
  const parts = await Promise.all([
    step('web', () => (skipWeb ? [] : collectWeb(project, user, out, deadline))),
    step('compass', () => collectCompass(project, out)),
    step('internal', () => collectInternal(project, scope, out)),
    // CPS 研究台情报只给内部经营角色；没传 access（调用方没声明身份）一律不取
    step('intel', () => (require('./opportunityVisibility').isCpsInternal(access) ? collectIntel(project, out) : [])),
  ]);
  const collected = parts.flat();

  const existing = new Set((await ProjectOpportunity.findAll({ where: { project_id: project.id }, attributes: ['dedupe_hash'], raw: true })).map((r) => r.dedupe_hash));
  const now = new Date();
  for (const row of collected) {
    if (row.source_url && !isHttp(row.source_url)) row.source_url = null;
    const hash = dedupeHash(row);
    if (existing.has(hash)) { out.skipped += 1; continue; }
    existing.add(hash);
    try {
      await ProjectOpportunity.create({ ...row, project_id: project.id, dept_id: project.dept_id, dedupe_hash: hash, run_id: out.run_id, found_at: now, created_by: user?.id || null, updated_by: user?.id || null });
      out.created += 1;
    } catch (e) {
      if (e.name === 'SequelizeUniqueConstraintError') out.skipped += 1; else out.errors.push(`写入：${e.message}`);
    }
  }
  return out;
}

/**
 * 每周一 09:20 自动巡查（商机雷达二期）：当期「进行中 / 合作中」且写了目标的重点工作，逐个跑一次多源搜索。
 * 不占任何人的每日次数；以全量范围运行（结果落台账后仍按各人的项目范围展示）。
 * 新发现的商机进入当周工作日报「本周新商机」，7 天未处理的由日报提醒项目负责人。
 */
async function patrolInProgressProjects({ now = new Date(), max = PATROL_MAX, deadlineMs = PATROL_DEADLINE_MS } = {}) {
  const { periodAt, inProjectPeriod } = require('../utils/projectPeriod');
  const { quarter, year } = periodAt(now);
  const scope = { type: 'all', value: null, deptId: -1, userId: -1, userName: null };
  const all = await Project.findAll({
    where: inProjectPeriod({ ...projectWhere(scope), status: { [Op.in]: ['进行中', '合作中'] }, goal: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: '' }] } }, quarter, year),
    attributes: ['id'], raw: true,
  });
  // 按「最久没巡查过」轮转：从未巡查过的优先，其余按最近一次巡查时间升序——
  // 固定截取最旧更新的项目会让后面的项目永远轮不到
  const lastRows = await ProjectOpportunity.findAll({
    where: { project_id: { [Op.in]: all.map((p) => p.id).concat([-1]) } },
    attributes: ['project_id', [ProjectOpportunity.sequelize.fn('MAX', ProjectOpportunity.sequelize.col('found_at')), 'last_found']],
    group: ['project_id'], raw: true,
  });
  const lastFound = new Map(lastRows.map((r) => [Number(r.project_id), new Date(r.last_found).getTime()]));
  const ordered = all.map((p) => p.id).sort((a, b) => (lastFound.get(Number(a)) || 0) - (lastFound.get(Number(b)) || 0) || a - b).slice(0, max);
  const projects = ordered.length ? await Project.findAll({ where: { id: { [Op.in]: ordered } } }) : [];
  projects.sort((a, b) => ordered.indexOf(Number(a.id)) - ordered.indexOf(Number(b.id)));

  const stats = { projects: projects.length, backlog: Math.max(0, all.length - projects.length), created: 0, skipped: 0, failed: 0, partial: 0, deferred: 0, web_down: false };
  const deadline = Date.now() + deadlineMs;
  let webDown = false; // 联网检索连续不可用：本轮余下项目只跑内部来源（状态保持到本轮结束）
  let webFails = 0;
  for (let i = 0; i < projects.length; i += 1) {
    const project = projects[i];
    if (Date.now() > deadline) { stats.deferred += projects.length - i; break; }
    try {
      // eslint-disable-next-line no-await-in-loop
      const r = await searchForProject({ project, user: null, scope, access: SYSTEM_ACCESS, skipWeb: webDown, deadline });
      stats.created += r.created; stats.skipped += r.skipped;
      if (r.errors && r.errors.length) stats.partial += 1;
      if ((r.errorCodes || []).includes('SEARCH_UNAVAILABLE')) { webFails += 1; if (webFails >= 2) webDown = true; }
    } catch (e) {
      if (e && e.busy) { stats.deferred += 1; continue; }
      stats.failed += 1;
      console.error(`[商机雷达] 巡查 项目 ${project.id} 失败:`, e.message);
    }
  }
  stats.web_down = webDown;
  console.log(`[商机雷达] 周一巡查完成：${stats.projects} 个项目，新增 ${stats.created}，重复 ${stats.skipped}，部分来源失败 ${stats.partial}，失败 ${stats.failed}，未处理 ${stats.deferred}， backlog ${stats.backlog}${webDown ? '（联网检索不可用，余下只跑内部来源）' : ''}`);
  // 一个项目都没处理成功：抛错让调度器记 failed 并重试
  if (projects.length > 0 && stats.failed === projects.length) throw new Error(`商机巡查全部失败（${stats.failed} 个项目）`);
  return stats;
}

module.exports = { searchForProject, patrolInProgressProjects, checkDailyLimit, buildQueries, dedupeHash, DAILY_LIMIT, _internal: { collectWeb, collectCompass, collectInternal, collectIntel, SYSTEM_PROMPT, norm } };
