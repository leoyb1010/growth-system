const { markScoped } = require('../utils/scopeWhere');
/**
 * 工作日报的「主动能力」板块（2026-10）：
 *   🩺 本周体检       —— 本周（周一 08:30 批量 / 手动）体检过的项目，一行索引
 *   🧲 本周新商机     —— 本周商机雷达新发现的商机（按日报项目范围收窄）
 *   ⏳ 商机待跟进     —— 发现超过 7 天仍未处理的商机，只提醒该项目的负责人（业务负责人路由），
 *                       每周第一个工作日提醒一次，不天天催
 * 日报是索引不是全文：每块最多 3 行，详情点进系统。
 */
const moment = require('moment');
const { Op } = require('sequelize');
const { Project, ProjectHealthCheck, ProjectOpportunity } = require('../models');
const oppVis = require('./opportunityVisibility');
const { inProjectPeriod } = require('../utils/projectPeriod');
const { todayString } = require('../utils/businessDate');
const { isWorkday, previousWorkday } = require('../utils/cnHolidays');
const owners = require('./businessOwnerService');

const UNTOUCHED_DAYS = 7;

// 日报对象是否渠道侧 / 是否有 CPS 内部经营权限（与 workReminderService 同一口径）
const isChannel = (u) => u.role === 'cps_channel_user' || u.cps_role === 'channel_user';
const isAdminRole = (u) => ['admin', 'super_admin'].includes(u.role);
const hasCpsOps = (u) => ['cps_admin', 'cps_ops', 'admin', 'ops'].includes(u.cps_role || '');

function isFirstWorkdayOfWeek(today = todayString()) {
  if (!isWorkday(today)) return false;
  return moment(previousWorkday(today)).isoWeek() !== moment(today).isoWeek();
}

function weekStart(now = new Date()) {
  return moment(now).startOf('isoWeek').toDate();
}

async function scopedProjects(scope, ctx) {
  return Project.findAll({
    where: inProjectPeriod(markScoped({ ...scope, status: { [Op.ne]: '完成' } }), ctx.quarter, ctx.year),
    attributes: ['id', 'name', 'owner_user_id', 'member_user_ids', 'dept_id'],
    raw: true,
  });
}

async function healthBlock(projects, now) {
  if (!projects.length) return null;
  const rows = await ProjectHealthCheck.findAll({
    where: { project_id: { [Op.in]: projects.map((p) => p.id) }, created_at: { [Op.gte]: weekStart(now) } },
    order: [['created_at', 'DESC']],
    attributes: ['project_id', 'confidence', 'result_json', 'generated_by'],
    raw: true,
  });
  if (!rows.length) return null;
  // 全范围体检会喂入相似项目：推理用到的项目必须全部在日报对象可见的项目里，否则这条不展示
  const allowed = new Set(projects.map((p) => Number(p.id)));
  const latest = new Map();
  for (const r of rows) {
    if (latest.has(r.project_id)) continue;
    let res = {};
    try { res = JSON.parse(r.result_json) || {}; } catch (e) { res = {}; }
    const ids = res.context_project_ids;
    // 没记来源的旧 AI 体检可能引用了别人的项目：受限收件人不展示（规则版不喂相似项目，照常展示）
    if (ids === undefined ? r.generated_by === 'ai' : !(Array.isArray(ids) && ids.length && ids.every((id) => allowed.has(Number(id))))) continue;
    latest.set(r.project_id, r);
  }
  if (!latest.size) return null;
  const name = new Map(projects.map((p) => [p.id, p.name]));
  const parts = [...latest.values()].slice(0, 3).map((r) => {
    let cause = '';
    try { cause = String(JSON.parse(r.result_json).root_cause || '').slice(0, 24); } catch (e) { cause = ''; }
    return `${String(name.get(r.project_id) || '').slice(0, 16)}(置信${r.confidence})${cause ? `：${cause}` : ''}`;
  });
  return {
    icon: '🩺',
    heading: `本周体检(${latest.size} 个项目)`,
    lines: [`${parts.join('；')}${latest.size > 3 ? ' 等' : ''}`],
    signals: [],
  };
}

async function newOpportunityBlock(projects, now, visCtx) {
  if (!projects.length) return null;
  const rows = oppVis.filterVisible(await ProjectOpportunity.findAll({
    where: { project_id: { [Op.in]: projects.map((p) => p.id) }, found_at: { [Op.gte]: weekStart(now) }, status: { [Op.in]: ['new', 'seen'] } },
    order: [['confidence', 'ASC'], ['found_at', 'DESC']],
    attributes: ['project_id', 'title', 'confidence', 'source_type', 'context_project_ids'],
    raw: true,
  }), visCtx);
  if (!rows.length) return null;
  const name = new Map(projects.map((p) => [p.id, p.name]));
  // confidence 是字符串枚举，按 high > medium > low 排
  const rank = { high: 0, medium: 1, low: 2 };
  rows.sort((a, b) => (rank[a.confidence] ?? 3) - (rank[b.confidence] ?? 3));
  const lines = rows.slice(0, 3).map((r, i) => `${i + 1}. ${String(r.title).slice(0, 34)}（${String(name.get(r.project_id) || '').slice(0, 12)}）`);
  if (rows.length > 3) lines.push(`…等 ${rows.length} 条，见「商机台账」`);
  return { icon: '🧲', heading: `本周新商机(${rows.length})`, lines, signals: [] };
}

async function untouchedOpportunityBlock(u, projects, now, visCtx) {
  if (!projects.length) return null;
  const mine = [];
  for (const p of projects) {
    // eslint-disable-next-line no-await-in-loop
    const ids = await owners.projectOwnerIds(p);
    if (ids.includes(Number(u.id))) mine.push(p);
  }
  if (!mine.length) return null;
  const cutoff = moment(now).subtract(UNTOUCHED_DAYS, 'days').toDate();
  // 只催办本人看得见的商机：台账里看不到的记录没法处理，催了也是死循环
  const rows = oppVis.filterVisible(await ProjectOpportunity.findAll({
    where: { project_id: { [Op.in]: mine.map((p) => p.id) }, status: 'new', found_at: { [Op.lte]: cutoff } },
    attributes: ['project_id', 'title', 'source_type', 'context_project_ids'],
    raw: true,
  }), { ...visCtx, allowedIds: new Set(mine.map((p) => Number(p.id))) });
  if (!rows.length) return null;
  const byProject = new Map();
  for (const r of rows) byProject.set(r.project_id, (byProject.get(r.project_id) || 0) + 1);
  const name = new Map(mine.map((p) => [p.id, p.name]));
  const lines = [...byProject.entries()].slice(0, 3).map(([pid, n]) => `${String(name.get(pid) || '').slice(0, 20)}：${n} 条未处理`);
  return {
    icon: '⏳',
    heading: `商机待跟进(${rows.length} 条超 ${UNTOUCHED_DAYS} 天)——采纳或忽略`,
    lines,
    signals: [{ sev: 5, text: `${rows.length} 条商机超 ${UNTOUCHED_DAYS} 天未处理` }],
    focus: byProject.size,
  };
}

/**
 * @param {object} u 日报对象（已按 ownerView 处理）
 * @param {object} ctx buildRunContext 的上下文（取 quarter/year）
 * @param {{projectScope: object, now?: Date, today?: string}} opts
 */
async function buildBlocks(u, ctx, { projectScope, allScope = false, now = new Date(), today = todayString() } = {}) {
  if (!projectScope) return [];
  const projects = await scopedProjects(projectScope, ctx);
  const out = [];
  // 日报收件人的可见性：全范围（空 where）看全部；其余按可见项目集合复核内部来源；intel 要内部经营角色
  // allScope 必须显式传：本人范围的 projectScope 只有 Op.or 符号键，Object.keys() 看不到，会被误判成全量
  const visCtx = {
    allScope: allScope === true,
    allowedIds: new Set(projects.map((p) => Number(p.id))),
    cpsInternal: !isChannel(u) && (isAdminRole(u) || hasCpsOps(u) || ['cps_admin', 'cps_ops'].includes(u.role)),
  };
  const hb = await healthBlock(projects, now); if (hb) out.push(hb);
  const nb = await newOpportunityBlock(projects, now, visCtx); if (nb) out.push(nb);
  if (isFirstWorkdayOfWeek(today)) {
    const ub = await untouchedOpportunityBlock(u, projects, now, visCtx); if (ub) out.push(ub);
  }
  return out;
}

module.exports = { buildBlocks, _internal: { healthBlock, newOpportunityBlock, untouchedOpportunityBlock, UNTOUCHED_DAYS } };
