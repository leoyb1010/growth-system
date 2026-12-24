/**
 * 周度经营洞察（2026-10 主动能力 P2-10）
 * ------------------------------------------------------------------
 * 每周五 18:45（18:30 预测快照+告警评估之后）生成一份草稿：
 *   · 指标变化按 公司 → 部门 → 渠道 → 项目 拆解（预测快照 7 日对比、CPS 分渠道周环比、项目状态/进展）
 *   · 带上上周的周报结论、未关闭行动项、上一份洞察的行动
 *   · 输出：归因链 + 3 条建议行动（负责人只能从候选名单选 ID）
 * 推理：与 AI 助理同一套思考模型（AI_ASSISTANT_MODEL），思考档 AI_PROACTIVE_REASONING_EFFORT（默认 medium）。管理员在「闭环」页确认后才分发：给每条行动建行动项，
 * 并给对应负责人发站内通知；驳回则不分发。LLM 不可用 → 规则版草稿，同样走确认。
 * 口径：GMV 精确匹配 'GMV'；学习会员 / CPS 是独立指标，不并入总计；净利润不进洞察（推算值）。
 */
const moment = require('moment');
const { withProjectCycles } = require('./projectCycleService');
const { projectReportFields } = require('../utils/projectReportSnapshot');
const { projectProgressText } = require('../utils/projectManagement');
const { Op } = require('sequelize');
const {
  WeeklyInsight, ForecastSnapshot, ForecastAlertEvent, CpsDailyMetric, CpsChannel, Project, ProjectUpdateLog,
  ActionItem, WeeklyReport, Department, User,
} = require('../models');
const { normalizeWeeklyInsight, normalizeDate } = require('../ai/utils/aiSchemas');
const { todayString, addDays } = require('../utils/businessDate');
const owners = require('./businessOwnerService');
const notificationService = require('./notificationService');

const PROFIT_RE = /利润/;

const SYSTEM_PROMPT = `你是网易有道增长团队的经营分析助手。我会给你本周的经营数据拆解（公司/部门预测快照 7 日对比、CPS 分渠道周环比、项目动态）、上周周报结论、未关闭的行动项、上周洞察的行动，以及候选负责人名单（带 ID）。
任务：写一份周度经营洞察，讲清「本周数字为什么这样变、变化落在哪个部门/渠道/项目、下周最该做哪三件事」。
严格要求：
1. 只引用给定数字，不许编造；同一个数字口径要一致。公司 GMV 以 forecast 里 scope=公司 的 GMV 行为准（只汇总计入总计的部门），不要自己把各部门相加；学习会员GMV、CPS GMV 是独立指标，不得加进总计。cps_channels 里的金额是渠道「实收」（元），不是消耗。
2. 不要出现「利润」「净利润」。
3. attribution_chain 按从总到分排列（company → department → channel → project），每条 finding 写变化与原因，evidence 写依据数字。
4. actions 恰好 3 条，具体可执行；owner_user_id 只能从候选负责人选，拿不准填 null；due_date 为 YYYY-MM-DD（下周内）或 null。
5. 持续运营项目按周期目标、检查点和运营状态判断；季度时间只作参考，历史总体百分比不可用于判定落后，资料不足明确待评估。
6. last_week_followup：一句话说上周洞察/结论里的行动兑现情况（没有就写「无上周行动」）。
只输出 JSON：{"headline":"一句话结论(40字内)","attribution_chain":[{"level":"company","subject":"公司","finding":"…","evidence":"…"}],"actions":[{"title":"…","why":"…","owner_user_id":null,"priority":"high","due_date":null}],"last_week_followup":"…"}`;

/** 业务时区「今天」所在的 ISO 周（周一 ~ 周日） */
function weekOf(today = todayString()) {
  const start = moment(today, 'YYYY-MM-DD').startOf('isoWeek');
  return { week_start: start.format('YYYY-MM-DD'), week_end: start.clone().add(6, 'days').format('YYYY-MM-DD') };
}

const r1 = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);

/** 预测快照：最新一天 vs 7 天前（同 scope/指标），去掉利润类 */
async function forecastDeltas(today) {
  const latestRow = await ForecastSnapshot.findOne({ where: { snapshot_date: { [Op.lte]: today } }, order: [['snapshot_date', 'DESC']], attributes: ['snapshot_date'], raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合' });
  if (!latestRow) return { as_of: null, rows: [] };
  const day = latestRow.snapshot_date;
  const prevDay = addDays(day, -7);
  const cur = await ForecastSnapshot.findAll({ where: { snapshot_date: day }, raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合' });
  const prevRow = await ForecastSnapshot.findOne({ where: { snapshot_date: { [Op.lte]: prevDay } }, order: [['snapshot_date', 'DESC']], attributes: ['snapshot_date'], raw: true });
  const prev = prevRow ? await ForecastSnapshot.findAll({ where: { snapshot_date: prevRow.snapshot_date }, raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合' }) : [];
  const key = (s) => `${s.scope_type}|${s.scope_id}|${s.indicator}`;
  const prevMap = new Map(prev.map((s) => [key(s), s]));
  const depts = new Map((await Department.findAll({ attributes: ['id', 'name'], raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合' })).map((d) => [d.id, d.name]));
  const rows = cur
    .filter((s) => !PROFIT_RE.test(s.indicator) && s.scope_type !== 'cps')
    .map((s) => {
      const p = prevMap.get(key(s));
      return {
        scope: s.scope_type === 'dept' ? (depts.get(s.scope_id) || `部门${s.scope_id}`) : '公司',
        level: s.scope_type === 'dept' ? 'department' : 'company',
        indicator: s.indicator,
        independent: s.indicator !== 'GMV' && /GMV/.test(s.indicator),
        p50_year: r1(s.p50_year), p50_year_7d_ago: p ? r1(p.p50_year) : null,
        prob_year: r1(s.prob_year), prob_year_7d_ago: p ? r1(p.prob_year) : null,
        gap_year: r1(s.gap_year),
      };
    });
  return { as_of: day, compare_to: prevRow?.snapshot_date || null, rows };
}

/** CPS 分渠道：近 7 天 vs 前 7 天实收 */
async function cpsChannelDeltas(today) {
  const d7 = addDays(today, -7); const d14 = addDays(today, -14);
  const rows = await CpsDailyMetric.findAll({
    where: { stat_date: { [Op.gte]: d14, [Op.lt]: today }, deleted_at: null },
    attributes: ['channel_id', 'stat_date', 'actual_amount', 'new_sign_count'], raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合',
  }).catch(() => []);
  const names = new Map((await CpsChannel.findAll({ attributes: ['id', 'name'], raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合' }).catch(() => [])).map((c) => [c.id, c.name]));
  const agg = new Map();
  for (const r of rows) {
    const a = agg.get(r.channel_id) || { cur: 0, prev: 0, sign_cur: 0, sign_prev: 0 };
    const isCur = String(r.stat_date) >= d7;
    a[isCur ? 'cur' : 'prev'] += Number(r.actual_amount) || 0;
    a[isCur ? 'sign_cur' : 'sign_prev'] += Number(r.new_sign_count) || 0;
    agg.set(r.channel_id, a);
  }
  return [...agg.entries()].map(([id, a]) => ({
    channel: names.get(id) || `渠道${id}`,
    revenue_7d_yuan: Math.round(a.cur), revenue_prev_7d_yuan: Math.round(a.prev),
    change_pct: a.prev > 0 ? r1(((a.cur - a.prev) / a.prev) * 100) : null,
    new_sign_7d: a.sign_cur, new_sign_prev_7d: a.sign_prev,
  }));
}

async function projectDynamics(weekStart) {
  const since = new Date(`${weekStart}T00:00:00+08:00`);
  const risky = await Project.findAll({ where: { status: { [Op.in]: ['风险', '阻塞中'] } }, attributes: ['id', 'name', 'status', 'management_mode', 'progress_pct', 'block_reason', 'risk_desc', 'dept_id'], limit: 10, raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合' });
  const logs = await ProjectUpdateLog.findAll({ where: { created_at: { [Op.gte]: since } }, attributes: ['project_id', 'status', 'progress_pct'], raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合' });
  const updated = new Set(logs.map((l) => l.project_id));
  return {
    risk_or_blocked: (await withProjectCycles(risky)).map((p) => ({ name: p.name, status: p.status, ...projectReportFields(p), progress_pct: p.management_mode === 'continuous' ? null : p.progress_pct, reason: String(p.block_reason || p.risk_desc || '').slice(0, 80) })),
    updated_this_week: updated.size,
  };
}

async function openActions(today) {
  const rows = await ActionItem.findAll({
    where: { status: { [Op.in]: ['pending', 'in_progress'] } },
    attributes: ['title', 'due_date', 'owner_id', 'source_type', 'source_id'], order: [['due_date', 'ASC']], limit: 15, raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合',
  });
  const external = await require('./actionSourceService').externalActionSources(rows);
  return rows.map((a) => ({ title: external(a) ? '跟进外部商机' : a.title, due_date: a.due_date, overdue: !!a.due_date && String(a.due_date) < today, source: a.source_type }));
}

async function candidateOwnerList() {
  const ids = [...new Set([
    ...(await owners.companyOwnerIds()),
    ...(await owners.cpsOwnerIds()),
    ...(await User.findAll({ where: { status: 'active', role: { [Op.in]: owners.DEPT_MANAGER_ROLES } }, attributes: ['id'], raw: true })).map((u) => u.id),
  ])];
  if (!ids.length) return [];
  const { USER_ATTRS, canReceive } = require('../utils/recipientEligibility');
  const rows = await User.findAll({ where: { id: { [Op.in]: ids } }, attributes: USER_ATTRS, raw: true });
  // 候选负责人必须读得到行动项：渠道账号与 ASO / CPS 专项账号不能被指派（含公司级经营数字的洞察不能发给它们）
  return rows.filter((u) => canReceive(u)).map((u) => ({ id: u.id, name: u.name, duty: owners.isCpsOwner(u) ? 'CPS' : (owners.DEPT_MANAGER_ROLES.includes(u.role) ? '部门经理' : '公司') }));
}

async function buildInputs(week) {
  const today = todayString();
  const last = await WeeklyReport.findOne({ where: { week_start: { [Op.lt]: week.week_start } }, order: [['week_start', 'DESC']], attributes: ['content_json'] });
  let lastContent = last?.content_json;
  if (typeof lastContent === 'string') { try { lastContent = JSON.parse(lastContent); } catch (e) { lastContent = null; } }
  const prevInsight = await WeeklyInsight.findOne({ where: { week_start: { [Op.lt]: week.week_start } }, order: [['week_start', 'DESC']], raw: true });
  let prevActions = [];
  if (prevInsight) { try { prevActions = (JSON.parse(prevInsight.result_json).actions || []).map((a) => a.title); } catch (e) { prevActions = []; } }
  const alerts = await ForecastAlertEvent.findAll({ where: { status: 'open' }, attributes: ['title', 'level', 'indicator'], order: [['created_at', 'DESC']], limit: 8, raw: true, systemBypass: '周度洞察：管理员确认后才分发，系统级只读聚合' });
  const candidates = await candidateOwnerList();
  return {
    candidates,
    payload: {
      week,
      forecast: await forecastDeltas(today),
      cps_channels: await cpsChannelDeltas(today),
      projects: await projectDynamics(week.week_start),
      open_forecast_alerts: alerts.filter((a) => !PROFIT_RE.test(a.indicator || '')).map((a) => ({ title: a.title, level: a.level })),
      last_week_conclusion: lastContent?.week_conclusion ? String(lastContent.week_conclusion).slice(0, 400) : null,
      last_insight_actions: prevActions,
      open_action_items: await openActions(today),
      candidate_owners: candidates.map((c) => ({ id: c.id, name: c.name, duty: c.duty })),
    },
  };
}

/** 规则版洞察：按预测变化最大的指标与告警给出归因与三条行动 */
function ruleInsight(payload, candidates) {
  const rows = payload.forecast.rows.filter((r) => r.p50_year != null && r.p50_year_7d_ago != null);
  rows.sort((a, b) => Math.abs((b.p50_year - b.p50_year_7d_ago)) - Math.abs((a.p50_year - a.p50_year_7d_ago)));
  const chain = rows.slice(0, 3).map((r) => ({
    level: r.level, subject: r.scope,
    finding: `${r.indicator} 全年预测 ${r.p50_year_7d_ago} → ${r.p50_year}`,
    evidence: `达成概率 ${r.prob_year_7d_ago ?? '—'}% → ${r.prob_year ?? '—'}%`,
  }));
  const worstCh = [...payload.cps_channels].filter((c) => c.change_pct != null).sort((a, b) => a.change_pct - b.change_pct)[0];
  if (worstCh && worstCh.change_pct < 0) chain.push({ level: 'channel', subject: worstCh.channel, finding: `近 7 天实收环比 ${worstCh.change_pct}%`, evidence: `${worstCh.revenue_prev_7d_yuan} → ${worstCh.revenue_7d_yuan} 元` });
  for (const p of payload.projects.risk_or_blocked.slice(0, 2)) chain.push({ level: 'project', subject: p.name, finding: `状态${p.status}`, evidence: p.reason || projectProgressText(p) });
  if (!chain.length) chain.push({ level: 'company', subject: '公司', finding: '本周预测与渠道无显著变化', evidence: '7 日对比变化不大' });
  const company = candidates.find((c) => c.duty === '公司');
  const cps = candidates.find((c) => c.duty === 'CPS');
  const actions = [];
  const top = rows[0];
  if (top) actions.push({ title: `复盘 ${top.scope}${top.indicator} 预测变化并确认追赶方案`, why: `全年预测 ${top.p50_year_7d_ago} → ${top.p50_year}`, owner_user_id: company?.id || null, owner_name: company?.name || null, priority: 'high', due_date: null });
  if (worstCh && worstCh.change_pct < 0) actions.push({ title: `核查 ${worstCh.channel} 实收下滑原因`, why: `近 7 天环比 ${worstCh.change_pct}%`, owner_user_id: cps?.id || null, owner_name: cps?.name || null, priority: 'medium', due_date: null });
  for (const p of payload.projects.risk_or_blocked) {
    if (actions.length >= 3) break;
    actions.push({ title: `推动「${String(p.name).slice(0, 20)}」解除${p.status}`, why: p.reason || '项目处于风险/阻塞', owner_user_id: null, owner_name: null, priority: 'medium', due_date: null });
  }
  while (actions.length < 3) actions.push({ title: '各负责人补齐本周项目进展与下一步', why: `本周有更新的项目 ${payload.projects.updated_this_week} 个`, owner_user_id: null, owner_name: null, priority: 'low', due_date: null });
  return {
    headline: top ? `${top.scope}${top.indicator} 全年预测 ${top.p50_year_7d_ago} → ${top.p50_year}` : '本周经营无显著变化',
    attribution_chain: chain.slice(0, 6),
    actions: actions.slice(0, 3),
    last_week_followup: payload.last_insight_actions.length ? `上周洞察 ${payload.last_insight_actions.length} 条行动，详见行动项列表` : '无上周行动',
  };
}

/**
 * 生成本周洞察草稿。已分发/已驳回的周不覆盖（force 才覆盖）。
 * @returns {Promise<WeeklyInsight>}
 */
async function generate({ force = false } = {}) {
  const week = weekOf();
  const existing = await WeeklyInsight.findOne({ where: { week_start: week.week_start } });
  if (existing && existing.status !== 'pending' && !force) return existing;
  const { payload, candidates } = await buildInputs(week);
  const llm = require('../ai/services/aiLLMProvider');
  let out = null; let model = 'rule';
  if (llm.isAvailable()) {
    try {
      // 与 AI 助理同一套思考模型（网关默认主模型不思考）；JSON 任务用中档思考，避免推理吃光 max_tokens
      const thinkingModel = process.env.AI_ASSISTANT_MODEL || 'cn/kimi-k3.1-pro-highspeed';
      let servedModel = null;
      out = await llm.chatJSON({
        onServed: (m) => { servedModel = m; },
        systemPrompt: SYSTEM_PROMPT,
        prompt: JSON.stringify(payload),
        taskType: 'weekly_business_insight',
        fallback: null,
        normalize: (o) => normalizeWeeklyInsight(o, { candidateOwners: candidates }),
        // 数字落地校验（§5.4 b）：输入 payload 里找不到的数字所在句删除，必填字段删光则标「未核实」
        groundNumbers: true,
        model: thinkingModel,
        reasoningEffort: process.env.AI_PROACTIVE_REASONING_EFFORT || 'medium',
        maxTokens: 4096,
        temperature: 0.3,
      });
      if (out && PROFIT_RE.test(JSON.stringify(out))) { console.warn('[周度洞察] 模型输出提及利润，降级规则版'); out = null; }
      if (out) model = servedModel || thinkingModel;
    } catch (e) {
      console.error('[周度洞察] LLM 失败，降级规则版:', e.message);
      out = null;
    }
  }
  const result = out || ruleInsight(payload, candidates);
  const nextWeekEnd = addDays(week.week_end, 7);
  result.actions = result.actions.map((a) => ({ ...a, due_date: a.due_date && a.due_date > week.week_end && a.due_date <= nextWeekEnd ? a.due_date : null }));
  const record = {
    week_start: week.week_start, week_end: week.week_end, status: 'pending',
    generated_by: out ? 'ai' : 'rule', model,
    result_json: JSON.stringify({ ...result, inputs_as_of: payload.forecast.as_of, metrics_snapshot: payload.forecast.rows.filter((r) => r.indicator === 'GMV') }),
  };
  if (existing) { await existing.update(record); return existing; }
  return WeeklyInsight.create(record);
}

function present(row) {
  if (!row) return null;
  let r = {};
  try { r = JSON.parse(row.result_json) || {}; } catch (e) { r = {}; }
  return {
    id: row.id, week_start: row.week_start, week_end: row.week_end, status: row.status,
    generated_by: row.generated_by, model: row.model, created_at: row.created_at,
    confirmed_at: row.confirmed_at, distributed_count: row.distributed_count,
    headline: r.headline || '', attribution_chain: r.attribution_chain || [], actions: r.actions || [],
    last_week_followup: r.last_week_followup || '', action_item_ids: r.action_item_ids || [],
  };
}

/**
 * 管理员确认并分发：选中的行动（默认全部）建行动项，负责人缺省 = 公司级负责人；
 * 给每位负责人发一条站内通知（外发统一并入次日工作日报，不单发）。
 */
async function confirmAndDistribute(row, { adminUser, actionIndexes = null } = {}) {
  if (row.status !== 'pending') { const e = new Error('这份洞察已处理'); e.statusCode = 409; throw e; }
  let r = {};
  try { r = JSON.parse(row.result_json) || {}; } catch (e) { r = {}; }
  const all = Array.isArray(r.actions) ? r.actions : [];
  const picked = Array.isArray(actionIndexes) ? all.filter((_, i) => actionIndexes.includes(i)) : all;
  // 先原子认领（pending → distributing）：并发确认只有一个成功，其余按 409 处理，不会重复建行动项
  const [claimed] = await WeeklyInsight.update(
    { status: 'distributing' },
    { where: { id: row.id, status: 'pending' } },
  );
  if (claimed !== 1) { const e = new Error('这份洞察已处理'); e.statusCode = 409; throw e; }
  const companyIds = await owners.companyOwnerIds();
  const created = [];
  const byOwner = new Map();
  const finalize = (count) => row.update({
    status: 'distributed', confirmed_by: adminUser.id, confirmed_at: new Date(), distributed_count: count,
    result_json: JSON.stringify({ ...r, action_item_ids: created.map((c) => c.id) }),
  });
  try {
  for (const a of picked) {
    let ownerId = Number(a.owner_user_id) || companyIds[0] || adminUser.id;
    // eslint-disable-next-line no-await-in-loop
    const { findAssignableOwner } = require('../utils/recipientEligibility');
    let u = await findAssignableOwner(ownerId);
    if (!u) { ownerId = companyIds[0] || adminUser.id; u = await findAssignableOwner(ownerId); }
    if (!u) { ownerId = adminUser.id; u = await findAssignableOwner(ownerId); }
    if (!u) continue; // 兜底账号也不可指派（理论上不会发生）：宁可少建一条，不派给读不到的人
    const canSeeFigures = require('../utils/recipientEligibility').canReadCompanyDigest(u);
    // 行动项会被创建人、负责人所在部门共同读取。原始结论只留在洞察详情和有权限的个人通知中。
    const task = owners.isCpsOwner(u) ? '核查本周 CPS 经营变化并反馈跟进计划'
      : canSeeFigures ? '复核本周经营变化并确认跟进方案' : '核对本部门本周经营变化并反馈跟进计划';
    const title = `${task}（行动 ${all.indexOf(a) + 1}）`;
    const due = normalizeDate(a.due_date) || addDays(todayString(), 7);
    // eslint-disable-next-line no-await-in-loop
    const item = await ActionItem.create({
      title,
      description: `来自周度经营洞察（${row.week_start} 周），请更新进展、负责人和预计完成时间。`,
      owner_id: ownerId,
      priority: ['low', 'medium', 'high', 'urgent'].includes(a.priority) ? a.priority : 'medium',
      status: 'pending', due_date: due,
      source_type: 'weekly_insight', source_id: row.id,
      created_by_ai: true, confirmed_by_user: true,
      created_by: adminUser.id, updated_by: adminUser.id,
    });
    created.push(item);
    if (!byOwner.has(ownerId)) byOwner.set(ownerId, { titles: [], canSeeFigures, expectedAccess: require('../utils/accessFingerprint').accessFingerprint(u) });
    byOwner.get(ownerId).titles.push(canSeeFigures ? [a.title, a.why].filter(Boolean).join('，').slice(0, 300) : item.title);
  }
  // 通知是尽力而为：发不出去不影响已建好的行动项
  for (const [uid, { titles, canSeeFigures, expectedAccess }] of byOwner) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await notificationService.notify([uid], {
        type: 'weekly_insight', channels: ['inapp'], level: 'info', expectedAccess,
        // 标题含公司 / 部门全年预测数字：只给看得到经营数据的人，专项账号只收行动标题
        title: canSeeFigures ? `本周经营洞察：${String(r.headline || '').slice(0, 60)}` : '本周经营洞察：分给你一条行动',
        body: `分给你的行动：\n${titles.map((t, i) => `${i + 1}. ${t}`).join('\n')}`,
        link: '/',  // 行动项在主控台与项目详情里看；/action-items 已重定向且部分负责人无闭环页权限
        data: { weekly_insight_id: row.id },
      });
    } catch (e) { console.error('[周度洞察] 通知负责人失败(不影响分发):', e.message); }
  }
  await finalize(byOwner.size);
  return { row, created };
  } catch (err) {
    // 不能把记录卡在 distributing：一条行动项都没建成就退回 pending（可重新确认）；已建了一部分就按已分发收尾
    if (created.length) await finalize(byOwner.size).catch(() => {});
    else await row.update({ status: 'pending' }).catch(() => {});
    throw err;
  }
}

async function dismiss(row, { adminUser }) {
  if (row.status !== 'pending') { const e = new Error('这份洞察已处理'); e.statusCode = 409; throw e; }
  await row.update({ status: 'dismissed', confirmed_by: adminUser.id, confirmed_at: new Date() });
  return row;
}

module.exports = { generate, present, confirmAndDistribute, dismiss, weekOf, _internal: { ruleInsight, forecastDeltas, cpsChannelDeltas, buildInputs, SYSTEM_PROMPT } };
