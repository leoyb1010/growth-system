/**
 * CPS 活系统一期 · 今日作战室接口（2026-11-06）
 * ------------------------------------------------------------------
 * 只给内部经营角色（cps_admin / cps_ops / 管理员）：渠道账号（cps_channel_user / cps_channel_viewer）
 * 一律 403——洞察、事项、阈值与金额都是内部判断，逐字段脱敏迟早会漏（同研究台的做法）。
 * 每个入口第一句就是 denyNonInternal 守卫，放在 try 外面，异常路径绕不过去。
 *
 * 成本敏感口径（留成比例、我方/渠道单客分成）再按 canSeeCpsSensitive 收一层，与研究台一致。
 */
const { Op } = require('sequelize');
const { CpsInsight, CpsDailyBrief, CpsAction, CpsDailyMetric } = require('../models');
const { success, error } = require('../utils/response');
const { logAudit } = require('../services/auditLogService');
const { canSeeCpsSensitive } = require('../utils/cpsAccess');
const { yesterdayString } = require('../utils/businessDate');
const calc = require('../services/cpsImpactCalculator');

const ACTION_STATUSES = ['open', 'doing', 'done', 'dropped'];
const INSIGHT_STATUSES = ['open', 'dismissed', 'resolved'];
const PRIORITY_RANK = { P0: 0, P1: 1, P2: 2 };

/* ------------------------------ 访问控制 ------------------------------ */

function isChannelSide(req) {
  const a = req.access || {};
  return a.dataScopeType === 'cps_channel' || a.cpsDataScopeType === 'cps_channel' || a.cpsCountOnly === true;
}

/** 内部经营角色 = 不是渠道侧 + 有 cps.write（cps_admin / cps_ops / 管理员 / cps_role=admin|ops 叠加） */
function isInternal(req) {
  const a = req.access || {};
  if (isChannelSide(req)) return false;
  return Array.isArray(a.permissions) && a.permissions.includes('cps.write');
}

function denyNonInternal(req, res) {
  if (isInternal(req)) return false;
  error(res, '作战室为内部经营数据，当前账号无权访问', 403, 403);
  return true;
}

function isAdmin(req) {
  const a = req.access || {};
  return !isChannelSide(req) && Array.isArray(a.permissions) && a.permissions.includes('cps.admin');
}

const operatorOf = (req) => ({ id: req.user?.id || req.access?.userId || null, name: req.user?.name || req.user?.username || req.access?.username || '' });

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const parseJson = (s, fallback = null) => { try { return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; } };
const toId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

/** 单位经济里的分成口径属于成本底牌：非授权人只看 LTV，不看分成比例与双方单客值 */
function maskUnitEconomics(ue, allowed) {
  if (!ue || allowed) return ue;
  const { our_share_rate, our_value, channel_value, share_note, ...rest } = ue; // eslint-disable-line camelcase, no-unused-vars
  return { ...rest, share_masked: true };
}

function serializeInsight(r) {
  const j = r && typeof r.toJSON === 'function' ? r.toJSON() : r;
  return { ...j, impact_amount: j.impact_amount == null ? null : Number(j.impact_amount), refs: parseJson(j.refs_json, {}), refs_json: undefined };
}
function serializeAction(r) {
  const j = r && typeof r.toJSON === 'function' ? r.toJSON() : r;
  return { ...j, expected_impact: j.expected_impact == null ? null : Number(j.expected_impact) };
}

/* ------------------------------ 读 ------------------------------ */

/** GET /api/cps/war-room?date=YYYY-MM-DD —— 最近一期（≤date）的简报 + 当期洞察 + 事项台账 */
async function getWarRoom(req, res) {
  if (denyNonInternal(req, res)) return;
  if (req.query.date && !validDate(req.query.date)) return error(res, '日期格式应为 YYYY-MM-DD', 400, 400);
  try {
    const where = req.query.date ? { brief_date: { [Op.lte]: req.query.date } } : {};
    const brief = await CpsDailyBrief.findOne({ where, order: [['brief_date', 'DESC']] });
    const sensitive = canSeeCpsSensitive(req);
    const [insights, actions] = await Promise.all([
      brief ? CpsInsight.findAll({ where: { last_seen_date: brief.brief_date, status: { [Op.ne]: 'dismissed' } }, limit: 200 }) : [],
      CpsAction.findAll({ where: { [Op.or]: [{ status: { [Op.in]: ['open', 'doing'] } }, { updated_at: { [Op.gte]: new Date(Date.now() - 30 * 86400000) } }] }, order: [['id', 'DESC']], limit: 100 }),
    ]);
    const list = insights.map(serializeInsight).sort((a, b) => (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority])
      || (Math.abs(b.impact_amount || 0) - Math.abs(a.impact_amount || 0)));
    const inputs = brief ? parseJson(brief.inputs_json, {}) : {};
    return success(res, {
      brief: brief ? {
        brief_date: brief.brief_date, mode: brief.mode, ai_error: brief.ai_error, headline: brief.headline, body: brief.body,
        model_version: brief.model_version, generated_at: brief.updated_at,
      } : null,
      kpis: brief ? parseJson(brief.kpi_json, null) : null,
      coverage: inputs.coverage || [],
      input_notes: inputs.notes || [],
      scenarios: (inputs.scenarios || []).map(({ ref, label, scenario, target_month, base, value, delta, basis }) => ({ ref, label, scenario, target_month, base, value, delta, basis })),
      unit_economics: maskUnitEconomics(inputs.unit_economics || null, sensitive),
      problems: list.filter((i) => i.insight_type === 'problem'),
      opportunities: list.filter((i) => i.insight_type === 'opportunity'),
      questions: list.filter((i) => i.insight_type === 'question'),
      actions: actions.map(serializeAction),
      can_admin: isAdmin(req),
      can_see_sensitive: sensitive,
    });
  } catch (err) {
    console.error('作战室查询失败:', err);
    return error(res, '加载作战室失败', 1, 500);
  }
}

/* ------------------------------ 情景小工具 ------------------------------ */

// 队列模型一次几百毫秒；滑杆拖动时同一锚点日的基线 5 分钟内复用
const baselineCache = new Map();
const BASELINE_TTL = 5 * 60 * 1000;
async function baselineFor(asOf) {
  const key = asOf || 'latest';
  const hit = baselineCache.get(key);
  if (hit && Date.now() - hit.at < BASELINE_TTL) return hit.value;
  const cohort = await require('../services/cpsCohortForecastService').getCohortForecast({ as_of: asOf || undefined, horizon_months: 6, allow_defaults: false, include_by_channel: false });
  const value = calc.baselineFromCohort(cohort);
  baselineCache.set(key, { at: Date.now(), value });
  if (baselineCache.size > 20) baselineCache.delete(baselineCache.keys().next().value);
  return value;
}

async function channelDailyNewSign(channelId, asOf, days = 14) {
  const end = asOf || yesterdayString();
  const d = new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - days + 1);
  const total = await CpsDailyMetric.sum('new_sign_count', { where: { channel_id: channelId, stat_date: { [Op.between]: [d.toISOString().slice(0, 10), end] } }, systemBypass: '作战室情景：渠道近 14 日新签（仅内部角色）' });
  return Number(total || 0) / days;
}

/** GET /api/cps/war-room/scenario?type=total_daily&daily=2500 | global_factor&factor=0.07 | channel_daily&channel_id=1&target_daily=900 */
async function getScenario(req, res) {
  if (denyNonInternal(req, res)) return;
  const q = req.query || {};
  if (q.as_of && !validDate(q.as_of)) return error(res, 'as_of 格式应为 YYYY-MM-DD', 400, 400);
  if (q.from_month && !/^\d{4}-\d{2}$/.test(String(q.from_month))) return error(res, 'from_month 格式应为 YYYY-MM', 400, 400);
  try {
    const baseline = await baselineFor(q.as_of || null);
    let scenario;
    if (q.type === 'channel_daily') {
      const cid = toId(q.channel_id);
      if (!cid) return error(res, 'channel_id 必须是正整数', 400, 400);
      const current = await channelDailyNewSign(cid, baseline.source?.as_of || q.as_of);
      scenario = { type: 'channel_daily', current_daily: Math.round(current * 10) / 10, target_daily: Number(q.target_daily), from_month: q.from_month };
    } else if (q.type === 'total_daily') {
      scenario = { type: 'total_daily', daily: Number(q.daily), from_month: q.from_month };
    } else if (q.type === 'global_factor') {
      scenario = { type: 'global_factor', factor: Number(q.factor), from_month: q.from_month };
    } else if (!q.type || q.type === 'baseline') {
      scenario = { type: 'baseline' };
    } else {
      return error(res, '不支持的情景类型', 400, 400);
    }
    const r = calc.runScenario(baseline, scenario);
    return success(res, { ...r, scenario, params: baseline.params, source: baseline.source });
  } catch (err) {
    if (err.badRequest) return error(res, err.message, 400, 400);
    console.error('作战室情景计算失败:', err);
    return error(res, '情景计算失败', 1, 500);
  }
}

/* ------------------------------ 洞察 ------------------------------ */

/** PATCH /api/cps/war-room/insights/:id  { status: open | dismissed | resolved } */
async function updateInsight(req, res) {
  if (denyNonInternal(req, res)) return;
  try {
    const status = String(req.body?.status || '');
    if (!INSIGHT_STATUSES.includes(status)) return error(res, '状态不合法', 400, 400);
    const row = await CpsInsight.findByPk(toId(req.params.id));
    if (!row) return error(res, '洞察不存在', 404, 404);
    const before = row.toJSON();
    await row.update({ status });
    await logAudit('cps_insights', row.id, 'update', operatorOf(req), before, row.toJSON());
    return success(res, serializeInsight(row), '已更新');
  } catch (err) {
    console.error('洞察更新失败:', err);
    return error(res, '更新失败', 1, 500);
  }
}

/** POST /api/cps/war-room/insights/:id/convert  { title?, owner_name?, review_date? } —— 一键转事项 */
async function convertInsight(req, res) {
  if (denyNonInternal(req, res)) return;
  try {
    const row = await CpsInsight.findByPk(toId(req.params.id));
    if (!row) return error(res, '洞察不存在', 404, 404);
    if (row.action_id) {
      const existing = await CpsAction.findByPk(row.action_id);
      if (existing) return success(res, serializeAction(existing), '已在台账中');
    }
    const b = req.body || {};
    if (b.review_date && !validDate(b.review_date)) return error(res, '复盘日期格式应为 YYYY-MM-DD', 400, 400);
    const op = operatorOf(req);
    const action = await CpsAction.create({
      insight_id: row.id,
      title: String(b.title || row.suggested_action || row.title).slice(0, 255),
      owner_name: b.owner_name ? String(b.owner_name).slice(0, 100) : null,
      status: 'open',
      expected_impact: row.impact_amount,
      expected_impact_note: row.impact_basis,
      review_date: b.review_date || null,
      created_by: op.id, created_by_name: op.name,
    });
    await row.update({ status: 'converted', action_id: action.id });
    await logAudit('cps_actions', action.id, 'create', op, null, action.toJSON());
    return success(res, serializeAction(action), '已转为事项');
  } catch (err) {
    console.error('洞察转事项失败:', err);
    return error(res, '转事项失败', 1, 500);
  }
}

/* ------------------------------ 事项台账 ------------------------------ */

function validateActionPayload(b, { creating }) {
  const out = {};
  if (creating || b.title !== undefined) {
    const t = String(b.title || '').trim();
    if (t.length < 2) return { err: '标题不能为空' };
    out.title = t.slice(0, 255);
  }
  if (b.status !== undefined) {
    if (!ACTION_STATUSES.includes(b.status)) return { err: '状态不合法' };
    out.status = b.status;
  }
  if (b.owner_name !== undefined) out.owner_name = b.owner_name ? String(b.owner_name).slice(0, 100) : null;
  if (b.review_date !== undefined) {
    if (b.review_date && !validDate(b.review_date)) return { err: '复盘日期格式应为 YYYY-MM-DD' };
    out.review_date = b.review_date || null;
    out.review_reminded_at = null;   // 改了复盘日就重新提醒
  }
  if (b.review_conclusion !== undefined) out.review_conclusion = b.review_conclusion ? String(b.review_conclusion).slice(0, 4000) : null;
  if (b.expected_impact !== undefined) {
    if (b.expected_impact !== null && b.expected_impact !== '' && !Number.isFinite(Number(b.expected_impact))) return { err: '预期影响必须是数字（元）' };
    out.expected_impact = b.expected_impact === null || b.expected_impact === '' ? null : Number(b.expected_impact);
  }
  if (b.expected_impact_note !== undefined) out.expected_impact_note = b.expected_impact_note ? String(b.expected_impact_note).slice(0, 2000) : null;
  return { out };
}

/** GET /api/cps/war-room/actions?status=open */
async function listActions(req, res) {
  if (denyNonInternal(req, res)) return;
  try {
    const where = {};
    if (req.query.status) {
      if (!ACTION_STATUSES.includes(req.query.status)) return error(res, '状态不合法', 400, 400);
      where.status = req.query.status;
    }
    const rows = await CpsAction.findAll({ where, order: [['id', 'DESC']], limit: 300 });
    return success(res, rows.map(serializeAction));
  } catch (err) {
    console.error('事项查询失败:', err);
    return error(res, '查询失败', 1, 500);
  }
}

/** POST /api/cps/war-room/actions */
async function createAction(req, res) {
  if (denyNonInternal(req, res)) return;
  try {
    const { out, err } = validateActionPayload(req.body || {}, { creating: true });
    if (err) return error(res, err, 400, 400);
    const op = operatorOf(req);
    const row = await CpsAction.create({ status: 'open', ...out, created_by: op.id, created_by_name: op.name });
    await logAudit('cps_actions', row.id, 'create', op, null, row.toJSON());
    return success(res, serializeAction(row), '已创建');
  } catch (e) {
    console.error('事项创建失败:', e);
    return error(res, '创建失败', 1, 500);
  }
}

/** PUT /api/cps/war-room/actions/:id */
async function updateAction(req, res) {
  if (denyNonInternal(req, res)) return;
  try {
    const row = await CpsAction.findByPk(toId(req.params.id));
    if (!row) return error(res, '事项不存在', 404, 404);
    const { out, err } = validateActionPayload(req.body || {}, { creating: false });
    if (err) return error(res, err, 400, 400);
    if (out.status && ['done', 'dropped'].includes(out.status) && !row.closed_at) out.closed_at = new Date();
    if (out.status && ['open', 'doing'].includes(out.status)) out.closed_at = null;
    const before = row.toJSON();
    await row.update(out);
    await logAudit('cps_actions', row.id, 'update', operatorOf(req), before, row.toJSON());
    return success(res, serializeAction(row), '已更新');
  } catch (e) {
    console.error('事项更新失败:', e);
    return error(res, '更新失败', 1, 500);
  }
}

/* ------------------------------ 人工投喂 ------------------------------ */

/** POST /api/cps/war-room/feed/parse  { text?, url? } —— 只返回草稿，不写库 */
async function parseFeed(req, res) {
  if (denyNonInternal(req, res)) return;
  try {
    const b = req.body || {};
    const text = typeof b.text === 'string' ? b.text : '';
    const url = typeof b.url === 'string' && b.url.trim() ? b.url.trim() : null;
    if (!text.trim() && !url) return error(res, '请粘贴文字或链接', 400, 400);
    if (text.length > 20000) return error(res, '文字太长（上限 2 万字）', 400, 400);
    const r = await require('../services/cpsIntelFeedService').parseDraft({ text, url, user: req.user });
    return success(res, r);
  } catch (e) {
    if (e.userFacing) return error(res, e.message, 400, 400);
    console.error('投喂解析失败:', e);
    return error(res, '整理失败', 1, 500);
  }
}

/** POST /api/cps/war-room/feed/confirm  { draft } —— 人确认后才入库；impact_level=high 立即推送 */
async function confirmFeed(req, res) {
  if (denyNonInternal(req, res)) return;
  try {
    const op = operatorOf(req);
    const row = await require('../services/cpsIntelFeedService').confirmDraft(req.body?.draft, op);
    await logAudit('cps_intel_feed', row.id, 'create', op, null, row);
    if (row.impact_level === 'high') {
      require('./cpsResearchController').notifyHighImpactIntel(row)
        .catch((e) => console.error('情报推送失败(已忽略):', e.message));
    }
    return success(res, row, row.impact_level === 'high' ? '已入库，并已推送（高影响）' : '已入库');
  } catch (e) {
    if (e.userFacing) return error(res, e.message, 400, 400);
    console.error('投喂入库失败:', e);
    return error(res, '入库失败', 1, 500);
  }
}

/* ------------------------------ 手动重跑（管理员） ------------------------------ */

let running = null;
/** POST /api/cps/war-room/run  { date? } —— 只算不推，供补跑与验收；同一时刻只跑一份 */
async function runNow(req, res) {
  if (denyNonInternal(req, res)) return;
  if (!isAdmin(req)) return error(res, '需要 cps.admin 权限', 403, 403);
  const date = req.body?.date || yesterdayString();
  if (!validDate(date)) return error(res, '日期格式应为 YYYY-MM-DD', 400, 400);
  if (running) return error(res, `已有一份分析在跑（${running}），请稍后刷新`, 409, 409);
  running = date;
  try {
    const r = await require('../services/cpsInsightService').runDailyInsights(date);
    return success(res, { date, mode: r.mode, ai_error: r.ai_error, items: r.items.length, created: r.created, refreshed: r.refreshed, dropped: r.dropped }, '已生成');
  } catch (e) {
    console.error('作战室手动重跑失败:', e);
    return error(res, `生成失败：${e.message}`, 1, 500);
  } finally {
    running = null;
  }
}

module.exports = {
  getWarRoom, getScenario, updateInsight, convertInsight, listActions, createAction, updateAction, parseFeed, confirmFeed, runNow,
  _internal: { isInternal, isChannelSide, denyNonInternal, maskUnitEconomics, validateActionPayload, baselineCache },
};
