/**
 * 每日工作日报（v1.40.0 职责装配版）
 * ------------------------------------------------------------------
 * 设计原则：**因人而异**——同一天不同职责的人收到不同重点的日报：
 *   aso_role 有值        → 🍎 ASO 业务块置顶（到榜率/昨日量级/消耗/关键词进出）
 *   cps_role=admin/ops   → 💵 CPS 业务块置顶（昨日实收+构成/7日均/预警数值）
 *   cps_channel_user     → 本渠道 CPS 数据+预警（数据隔离）
 *   admin                → 💰 公司全局经营（GMV总计+各组+独立指标+CPS流水+全年预测）
 *   dept_manager         → 💰 本部门 KPI + 部门预测
 *   人人都有             → 📁 项目进度（职责相关⭐置顶）+ ⏰ 行动项
 *   🎯 结论行            → 扫描全部模块的 ⚠️ 信号按严重度排序（经营落后也点名）
 *
 * 触发（日报逻辑）：工作日 09:40 **人人必发**（除督导）——无异常也发"正常版"；
 * 当日站内去重幂等；启动补偿。重查询(ASO看板/预测/CPS流水)按次运行共享缓存，
 * 不随用户数线性放大。buildRemindersForUser 保持原样（登录弹窗 /me/daily-reminders 同源）。
 */
const cron = require('./safeCron');
const pushTargetService = require('./pushTargetService');
const { Op } = require('sequelize');
const moment = require('moment');
const {
  User, Project, Department, ActionItem, CpsAlertEvent, CpsChannel, CpsProduct, Kpi, CpsDailyMetric, Notification,
  AsoProduct, AsoDailyKeywordMetric, AsoProductBaselineMetric,
} = require('../models');
const { attachRates } = require('./cpsCalcService');
const notificationService = require('./notificationService');
const { getQuarterTimeProgress } = require('../utils/timeProgress');
const { isDeptInGmvTotal } = require('../utils/gmvComposition');
const cpsSentinelService = require('./cpsSentinelService');
const alertMemory = require('./alertMemoryService');
const { isWorkday, previousWorkday, hasCalendar } = require('../utils/cnHolidays');
const { todayString } = require('../utils/businessDate');
const { withProjectCycles } = require('./projectCycleService');
const { projectProgressText } = require('../utils/projectManagement');
const { inProjectPeriod } = require('../utils/projectPeriod');

const EXCLUDED_ROLES = ['supervisor']; // 督导不推送（前端弹窗同口径豁免）
const DIV = '━━━━━━━━━━━━━━';
// 独立业务指标在公司视角展示的清单（口径:不计入总计,仅独立展示）
const INDEPENDENT_KPI_SHOWN = ['学习会员GMV', 'CPS GMV'];

function currentQuarter() {
  const m = new Date().getMonth();
  return m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
}

// SQLite 取回的时间戳形如 "2026-08-23 14:07:25.211 +00:00"：既不是 ISO 也不是 RFC2822，
// moment(串) 会退到 js Date() 并打一整段 deprecation 堆栈（raw:true 的查询必然踩到），
// 把真实报错埋进噪音。这里显式声明格式；已经是 Date / moment 对象或标准 ISO 串的照常走。
const DB_TIME_FORMATS = [
  moment.ISO_8601,
  'YYYY-MM-DD HH:mm:ss.SSS Z',
  'YYYY-MM-DD HH:mm:ss Z',
  'YYYY-MM-DD HH:mm:ss.SSS',
  'YYYY-MM-DD HH:mm:ss',
];
function toMoment(v) {
  if (v == null) return moment.invalid();
  if (v instanceof Date || moment.isMoment(v)) return moment(v);
  const m = moment(String(v), DB_TIME_FORMATS, true);
  // 兜底也不能退回 moment(串)——那条路径就是 deprecation 的来源；交给 Date 解析后再包
  return m.isValid() ? m : moment(new Date(String(v)));
}

function projectScope(user) {
  // 与项目列表同一口径（utils/scopeWhere 的 project 资源）：all / department / self
  const { scopedWhere, markScoped } = require('../utils/scopeWhere');
  const a = accessOf(user);
  // 没有 project.read 的账号（渠道商等外部角色）不给任何项目：渠道范围对非 CPS 资源会退回部门范围，
  // 绝不能让外部账号因此看到内部项目名。返回空集而不是抛错——否则这类账号的日报与每日提醒会直接失败。
  if (a.dataScopeType === 'cps_channel' || !a.permissions.includes('project.read')) return markScoped({ id: -1 });
  // 部门 / 本人范围却没有部门（HTTP 入口会 403）：日报侧同样失败关闭。
  // 不能只靠「部门没配」以外的推断——没有部门就没有可收窄的范围，dept_id IS NULL 会误匹配到无部门项目。
  if ((a.dataScopeType === 'department' || a.dataScopeType === 'self') && !user.dept_id) {
    // 被降格成普通成员视角的管理员（ownerView 标记 admin_account）没有部门：
    // 只按本人负责 / 创建 / 协作收窄（v1.117.5 的口径），不能拼 dept_id: null（会误匹配到无部门项目）
    if (user.admin_account) {
      const { memberLikeClauses } = require('../utils/projectMembers');
      const or = [{ owner_user_id: user.id }, { creator_id: user.id }, ...memberLikeClauses(user.id)];
      if (user.name) or.push({ owner_name: user.name });
      return markScoped({ [Op.or]: or });
    }
    return markScoped({ id: -1 });
  }
  return scopedWhere('project', { type: a.dataScopeType, deptId: user.dept_id, userId: user.id, userName: user.name });
}

/* ================= 登录弹窗用的每日提醒（保持原样,与 /me/daily-reminders 同源） ================= */
async function buildRemindersForUser(user) {
  const quarter = currentQuarter();
  const scope = projectScope(user);
  const staleDate = moment().subtract(3, 'days').toDate();
  const dueLimit = moment().add(3, 'days').endOf('day').toDate();
  const today = moment().startOf('day');

  const deptInclude = [{ model: Department, attributes: ['id', 'name'] }];

  // 未结束项目跨季度/跨年继续提醒；已结束和未来项目不混入当前工作。
  const year = new Date().getFullYear();
  const riskProjects = await Project.findAll({
    where: inProjectPeriod({ ...scope, status: '风险' }, quarter, year),
    include: deptInclude,
    attributes: ['id', 'name', 'dept_id', 'progress_pct', 'updated_at'],
    order: [['updated_at', 'ASC']],
    limit: 30,
    systemBypass: 'workReminderService：按目标用户 scope 汇总风险项目',
  });
  const staleProjects = await Project.findAll({
    where: inProjectPeriod({ ...scope, status: { [Op.ne]: '完成' }, updated_at: { [Op.lt]: staleDate } }, quarter, year),
    include: deptInclude,
    attributes: ['id', 'name', 'dept_id', 'updated_at'],
    order: [['updated_at', 'ASC']],
    limit: 30,
    systemBypass: 'workReminderService：按目标用户 scope 汇总停滞项目',
  });
  const actionItems = accessOf(user).permissions.includes('action_item.read') ? (await ActionItem.findAll({
    where: {
      owner_id: user.id,
      status: { [Op.in]: ['pending', 'in_progress'] },
      due_date: { [Op.ne]: null, [Op.lte]: dueLimit },
    },
    attributes: ['id', 'title', 'due_date', 'priority'],
    order: [['due_date', 'ASC']],
    limit: 30,
    systemBypass: 'workReminderService：按目标用户 owner_id 汇总行动项',
  })) : [];

  let cpsAlerts = [];
  // CPS 预警按 CPS 专用范围给：渠道口径只看绑定渠道（叠加 channel_user 的内部角色也一样），内部运营看全部
  const channelScope = channelCpsScope(user);
  // 只读观察者是给外部渠道看签约量的账号：内部运营告警不进它的每日提醒（与实时推送同一口径）
  if (accessOf(user).cpsCountOnly) {
    cpsAlerts = [];
  } else if (channelScope === false) {
    cpsAlerts = []; // 渠道账号没绑渠道或白名单损坏：不给 CPS 内容
  } else if (channelScope) {
    cpsAlerts = await CpsAlertEvent.findAll({
      where: { status: 'open', channel_id: channelScope.channelId, ...(channelScope.productIds ? { product_id: { [Op.in]: channelScope.productIds } } : {}) },
      include: [{ model: CpsChannel, as: 'channel', attributes: ['id', 'name'] }],
      attributes: ['id', 'title', 'level', 'channel_id', 'product_id', 'stat_date'],
      order: [['created_at', 'DESC']], limit: 30,
      systemBypass: 'workReminderService：按绑定渠道汇总 CPS 预警',
    });
  } else if (isAdminRole(user) || hasCpsOps(user)) {
    cpsAlerts = await CpsAlertEvent.findAll({
      where: { status: 'open' },
      include: [{ model: CpsChannel, as: 'channel', attributes: ['id', 'name'] }],
      attributes: ['id', 'title', 'level', 'channel_id', 'product_id', 'stat_date'],
      order: [['created_at', 'DESC']], limit: 30,
      systemBypass: 'workReminderService：内部角色汇总未处理 CPS 预警',
    });
  }

  const groups = [];
  if (riskProjects.length) {
    groups.push({
      type: 'risk', title: '风险项目', count: riskProjects.length,
      items: riskProjects.map(p => ({ id: p.id, name: p.name, dept: p.Department?.name || '', progress_pct: p.progress_pct, link: `/projects?focus=${p.id}` })),
    });
  }
  if (staleProjects.length) {
    groups.push({
      type: 'stale', title: '进度未更新（超3天）', count: staleProjects.length,
      items: staleProjects.map(p => ({ id: p.id, name: p.name, dept: p.Department?.name || '', days: moment().diff(toMoment(p.updated_at), 'days'), link: `/week` })),
    });
  }
  if (actionItems.length) {
    groups.push({
      type: 'action_due', title: '动作项临期/逾期', count: actionItems.length,
      items: actionItems.map(a => {
        const overdue = toMoment(a.due_date).isBefore(today);
        return { id: a.id, name: a.title, due_date: a.due_date, overdue, priority: a.priority, link: `/action-items` };
      }),
    });
  }
  if (cpsAlerts.length) {
    groups.push({
      type: 'cps_alert', title: '业务预警（CPS）', count: cpsAlerts.length,
      items: cpsAlerts.map(a => ({ id: a.id, name: a.title, level: a.level, channel: a.channel?.name || '', link: `/cps` })),
    });
  }

  const count = groups.reduce((s, g) => s + g.count, 0);
  return { date: moment().format('YYYY-MM-DD'), count, groups };
}

/* ================= 职责判定 ================= */
// 角色判定统一走 auth.js 的 buildAccess（规范角色名、渠道只读观察者、主角色 cps_admin / cps_ops 都能正确识别）。
// CPS 相关判定一律看「CPS 专用范围」：主角色是渠道账号、或内部角色叠加了 cps_role=channel_user 的，
// CPS 数据范围都是 cps_channel——必须按本渠道收窄；看主业务范围会把这两类都误判成内部运营。
function accessOf(u) {
  const { buildAccess } = require('../middleware/auth');
  return buildAccess(u);
}
function isAdminRole(u) { return accessOf(u).role === 'super_admin'; }
function isMgr(u) { return accessOf(u).dataScopeType === 'department' && !!u.dept_id; }
function hasAso(u) { return ['admin', 'ops', 'viewer'].includes(u.aso_role) && accessOf(u).permissions.includes('aso.read'); }
function hasCpsOps(u) {
  const a = accessOf(u);
  if (a.cpsDataScopeType === 'cps_channel') return false; // CPS 范围是本渠道：按渠道口径出数，不看全部渠道
  return a.permissions.includes('cps.write');
}
function isChannel(u) { return accessOf(u).cpsDataScopeType === 'cps_channel'; }

/**
 * 渠道账号的 CPS 范围：{ channelId, productIds }；不是渠道账号返回 null（内部角色看全部）。
 * 渠道账号没绑渠道、或产品白名单配置损坏 → 返回 false（不给任何 CPS 内容，失败关闭）。
 */
function channelCpsScope(u) {
  if (!isChannel(u)) return null;
  const a = accessOf(u);
  if (!u.cps_channel_id || a.cpsProductScopeInvalid) return false;
  // 产品白名单以权限上下文为准（与 CPS 页面、AI 助理工具同一份解析结果），不自己再 parse 一遍
  return { channelId: Number(u.cps_channel_id), productIds: a.cpsProductIds.length ? a.cpsProductIds : null };
}
const inCpsScope = (scope, row) => Number(row.channel_id) === scope.channelId && (!scope.productIds || scope.productIds.includes(Number(row.product_id)));

function roleBadge(u, deptName) {
  const parts = [];
  if (hasAso(u)) parts.push('ASO 负责人');
  if (!isAdminRole(u) && hasCpsOps(u)) parts.push('CPS 运营');
  if (isAdminRole(u)) parts.push('管理员·全局视角');
  else if (isMgr(u)) parts.push((deptName ? deptName : '部门') + '经理');
  if (isChannel(u)) parts.push('渠道伙伴');
  return parts.join(' · ') || '成员';
}

/* ================= 数字格式 ================= */
function fmtWan(v) {
  const n = Number(v) || 0;
  return Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}亿` : `${Math.round(n)}万`;
}
function fmtYuan(v) { return '¥' + Math.round(Number(v) || 0).toLocaleString(); }
function pct(a, t) { return Number(t) > 0 ? Math.round((Number(a) / Number(t)) * 100) : 0; }

/* ================= 按次运行共享上下文（重查询只算一次） ================= */
/**
 * 上一份日报之后、昨天之前没有被任何日报检查过的数据日（周一是上周五、周六；长假后是整个假期）。
 * 每份日报只查昨天的数据，所以这些日子里的单日突发异动必须补查；持续偏离、断供、空白
 * 由昨天那次检测覆盖，这里只收单日异动。
 */
async function missedSentinelDays(today = todayString(), onError = null) {
  const out = [];
  const lastChecked = moment(previousWorkday(today)).subtract(1, 'day');
  for (let d = lastChecked.clone().add(1, 'day'); d.isBefore(moment(today).subtract(1, 'day'), 'day'); d.add(1, 'day')) {
    const date = d.format('YYYY-MM-DD');
    // 补查失败 ≠ 那天没有异动（M1）：失败的日子交给调用方记成「数据不全」，不再静默当成无异动
    // eslint-disable-next-line no-await-in-loop
    const r = await cpsSentinelService.runSentinel(date).catch((e) => { if (onError) onError(date, e); return null; });
    const spikes = r ? cpsSentinelService._internal.foldAnomalies(r.anomalies.filter((a) => a.is_bad && a.kind !== 'persistent')) : [];
    if (spikes.length) out.push({ date, anomalies: spikes });
  }
  return out;
}

/* ---- 读失败 ≠ 无信号（2026-10 M1） ----
 * 构建上下文时任何一块读库失败，原来一律 `.catch(() => [])`：下游拿到空数组就判成「今日无信号」，
 * 要么被降噪静默，要么给负责人发「今日正常」（和 r9 红线哨兵事故同一类）。
 * 现在每块读失败都记进 ctx.degraded（哪一块、给谁看），日报置顶一行「数据不全：X 读取失败」，
 * 并告警管理员（adminAlertService 自带 30 分钟节流）。读失败的那块仍按空数据继续，其余板块照出。
 * audience：all=人人；biz=管理员/部门经理（经营数据）；cps=管理员/CPS 运营/渠道；aso=ASO 负责人；
 *           sentinel=推送目标账号（哨兵板块只给他）。
 */
const DEGRADED_AUDIENCE = {
  all: () => true,
  biz: (u) => isAdminRole(u) || !!isMgr(u),
  cps: (u) => isAdminRole(u) || hasCpsOps(u) || isChannel(u),
  aso: (u) => hasAso(u),
  sentinel: (u) => pushTargetService.isTargetUser(u),
};

function recordDegraded(ctx, key, label, audience, err) {
  if (!ctx.degraded) ctx.degraded = [];
  const message = String((err && err.message) || err || '未知错误').slice(0, 200);
  console.error(`[工作日报] ${label}读取失败（已标记数据不全，不按无信号处理）:`, message);
  const existing = ctx.degraded.find((d) => d.key === key);
  if (existing) return existing;
  const entry = { key, label, audience, error: message };
  ctx.degraded.push(entry);
  // 上下文构建完成之后才出现的失败（惰性加载的 ASO / 预测）单独告警；构建期间的失败在构建末尾合并成一条
  if (ctx.built) notifyDegraded([entry]);
  return entry;
}

function notifyDegraded(entries) {
  if (!entries || !entries.length) return;
  const labels = entries.map((d) => d.label).join('、');
  const detail = entries.map((d) => `· ${d.label}：${d.error}`).join('\n');
  require('./adminAlertService')
    .notifyAdmin(`work_reminder_degraded:${entries.map((d) => d.key).sort().join(',')}`,
      `工作日报数据不全：${labels} 读取失败`,
      `今天的日报照常发出，但这些板块按空数据处理，收件人会看到「数据不全」提示：\n${detail}`)
    .catch((e) => console.error('[工作日报] 数据不全告警未送达:', e.message));
}

/** 该用户日报里应当提示的「数据不全」板块；没有返回 null。 */
function degradedBlock(u, ctx) {
  const items = (ctx && ctx.degraded || []).filter((d) => (DEGRADED_AUDIENCE[d.audience] || DEGRADED_AUDIENCE.all)(u));
  if (!items.length) return null;
  const labels = [...new Set(items.map((d) => d.label))].join('、');
  const text = `数据不全：${labels} 读取失败`;
  return {
    icon: '!',
    heading: '数据不全',
    lines: [`${text}，相关板块按空数据处理，不代表今日正常`],
    signals: [{ sev: 0, text }],
    focus: 1,
  };
}

async function buildRunContext() {
  const quarter = currentQuarter();
  const year = new Date().getFullYear();
  const tp = Math.round(getQuarterTimeProgress(quarter, year, new Date()));
  const ctx = { quarter, year, tp, deptForecast: new Map(), degraded: [], built: false };
  const read = (key, label, audience, promise, fallback) => promise.catch((e) => {
    recordDegraded(ctx, key, label, audience, e);
    return fallback;
  });

  ctx.depts = await read('departments', '部门', 'all', Department.findAll({ raw: true }), []);
  ctx.deptName = new Map(ctx.depts.map((d) => [d.id, d.name]));
  // 显式配置的部门负责人（departments.manager_user_id）：userId → deptId，日报按部门经理视角出数
  ctx.managedDept = await require('./businessOwnerService').managedDeptMap();
  ctx.kpis = await read('kpis', 'KPI', 'biz', Kpi.findAll({ where: { quarter, year }, raw: true, systemBypass: '日报共享上下文：按接收人部门筛选季度 KPI' }), []);
  // CPS 预警事件没有自动关闭：不限窗口的话，几个月前没人 ack 的事件会天天挂在日报里。
  // 更早的 open 事件仍在 CPS 预警页可见，日报只提醒近 14 天的。
  ctx.openAlerts = await read('cps_alerts', 'CPS 预警', 'cps', CpsAlertEvent.findAll({
    systemBypass: '日报共享上下文：按接收人权限筛选预警',
    where: { status: 'open', created_at: { [Op.gte]: moment().subtract(14, 'days').startOf('day').toDate() } },
    include: [{ model: CpsChannel, as: 'channel', attributes: ['id', 'name'] }],
    order: [['created_at', 'DESC']],
  }), []);

  // 异动哨兵：09:00 已单独推过一次给管理员，这里并进 09:40 的日报是为了
  // 让「今天该看什么」只有一个入口 —— 两条推送各说一半是最容易被忽略的形态。
  // 整个 ctx 只跑一次：按人跑的话，二十个人就是二十遍 90 天全表扫描。
  ctx.sentinel = await read('sentinel', '异动哨兵', 'sentinel',
    cpsSentinelService.runSentinel(moment().subtract(1, 'day').format('YYYY-MM-DD')), null);
  // 推送目标账号没配好是配置问题不是读失败（pushTargetService 自己会告警），而且那时没人看得到哨兵板块；
  // 此处取不到就按「无提醒记录」处理——结果是多报不是漏报，所以不计入数据不全。
  const targetId = await pushTargetService.resolveTargetUserId().catch(() => null);
  ctx.sentinelKnown = await read('sentinel_memory', '哨兵提醒记录', 'sentinel', alertMemory.knownSentinelFingerprints(targetId), null);
  const missedFailed = [];
  ctx.sentinelMissed = await read('sentinel_missed', '节假日漏检哨兵', 'sentinel',
    missedSentinelDays(todayString(), (date, e) => missedFailed.push({ date, e })), []);
  if (missedFailed.length) {
    recordDegraded(ctx, 'sentinel_missed', `节假日漏检哨兵（${missedFailed.map((f) => f.date).join('、')}）`, 'sentinel', missedFailed[0].e);
  }

  // CPS 昨日流水 + 近7日日均（含渠道/产品维度,渠道账号收窄与新签质量分析用）
  const yd = moment().subtract(1, 'day').format('YYYY-MM-DD');
  ctx.yd = yd;
  ctx.cpsYesterday = await read('cps_yesterday', 'CPS 昨日流水', 'cps', CpsDailyMetric.findAll({
    systemBypass: '日报共享上下文：按接收人渠道和产品筛选昨日流水',
    where: { stat_date: yd, deleted_at: null },
    attributes: ['channel_id', 'product_id', 'actual_amount', 'new_sign_amount', 'renewal_amount',
      'new_sign_count', 'new_terminate_count', 'new_refund_count'],
    raw: true,
  }), []);
  ctx.cpsChannelName = new Map((await read('cps_names', 'CPS 渠道/产品名', 'cps', CpsChannel.findAll({ attributes: ['id', 'name'], raw: true }), [])).map((c) => [c.id, c.name]));
  ctx.cpsProductName = new Map((await read('cps_names', 'CPS 渠道/产品名', 'cps', CpsProduct.findAll({ attributes: ['id', 'name'], raw: true }), [])).map((p) => [p.id, p.name]));
  ctx.cps7 = await read('cps_7d', 'CPS 近 7 日流水', 'cps', CpsDailyMetric.findAll({
    systemBypass: '日报共享上下文：按接收人权限汇总近七日流水',
    where: { stat_date: { [Op.gte]: moment().subtract(7, 'day').format('YYYY-MM-DD'), [Op.lt]: moment().format('YYYY-MM-DD') }, deleted_at: null },
    attributes: ['channel_id', 'product_id', 'actual_amount'],
    raw: true,
  }), []);

  // ASO 分产品日数据（有 aso 角色的人才需要,惰性一次加载）
  ctx.getAsoDaily = async () => {
    if (ctx._asoDaily !== undefined) return ctx._asoDaily;
    try {
      const d7start = moment(yd).subtract(6, 'day').format('YYYY-MM-DD');
      const products = await AsoProduct.findAll({ where: { status: 'active' }, attributes: ['id', 'code', 'name'], order: [['id', 'ASC']], raw: true });
      const ydRows = await AsoDailyKeywordMetric.findAll({
        where: { stat_date: yd },
        attributes: ['product_id', 'keyword_id', 'current_rank', 'yesterday_rank', 'today_volume', 'cost_amount'],
        raw: true,
      });
      const weekRows = await AsoDailyKeywordMetric.findAll({
        where: { stat_date: { [Op.between]: [d7start, yd] } },
        attributes: ['product_id', 'today_volume', 'cost_amount'],
        raw: true,
      });
      const baselines = await AsoProductBaselineMetric.findAll({
        where: { stat_date: { [Op.lte]: yd } },
        attributes: ['product_id', 'stat_date', 'category_rank'],
        order: [['stat_date', 'DESC']],
        raw: true,
      });
      ctx._asoDaily = { products, ydRows, weekRows, baselines };
    } catch (e) { ctx._asoDaily = null; recordDegraded(ctx, 'aso_daily', 'ASO 日数据', 'aso', e); }
    return ctx._asoDaily;
  };
  // 预测（公司级/部门级,惰性+缓存）
  ctx.getForecast = async (deptFilter) => {
    const key = deptFilter || 0;
    if (ctx.deptForecast.has(key)) return ctx.deptForecast.get(key);
    let fc = null;
    try { fc = await require('./dashboardForecastService').getForecast(deptFilter ? { deptFilter } : {}); }
    catch (e) { /* 预测失败不影响日报主体，但要标「数据不全」（M1） */ recordDegraded(ctx, 'forecast', '经营预测', 'biz', e); }
    ctx.deptForecast.set(key, fc);
    return fc;
  };
  ctx.built = true;
  notifyDegraded(ctx.degraded);
  return ctx;
}

/* ================= 业务模块（每个返回 {icon, heading, lines[], signals[]}） ================= */
// signal: {sev, text} —— sev 越小越严重:1 风险/逾期 2 经营落后/量级异常 3 停滞 4 预警 5 临期

/* ---- ASO 分产品统计(纯函数,可单测) ---- */
// T1/T2/T3 为累计口径:T1=第1名、T2=前2名、T3=前3名(排名需≥1)
function asoTierStats(rows) {
  const inTier = (r, n) => Number(r) >= 1 && Number(r) <= n;
  return {
    optimized: new Set(rows.map((r) => r.keyword_id)).size,
    t1: rows.filter((r) => inTier(r.current_rank, 1)).length,
    t2: rows.filter((r) => inTier(r.current_rank, 2)).length,
    t3: rows.filter((r) => inTier(r.current_rank, 3)).length,
  };
}
// 上榜变动:current_rank vs yesterday_rank 逐词比较,{upN, downN}
function asoTierChanges(rows) {
  const inTier = (r, n) => Number(r) >= 1 && Number(r) <= n;
  const out = {};
  for (const n of [1, 2, 3]) {
    let up = 0, down = 0;
    for (const r of rows) {
      const now = inTier(r.current_rank, n);
      const was = inTier(r.yesterday_rank, n);
      if (now && !was) up++;
      else if (!now && was) down++;
    }
    out[`up${n}`] = up; out[`down${n}`] = down;
  }
  return out;
}
// 分类榜排名格式:3(↑1)/3(↓2)/3(持平)/--
function fmtRankDelta(cur, prev) {
  if (cur == null) return '--';
  if (prev == null) return `${cur}`;
  const d = Number(prev) - Number(cur); // 数值变小=排名上升
  return `${cur}(${d > 0 ? `↑${d}` : d < 0 ? `↓${-d}` : '持平'})`;
}

/**
 * ASO 业务块(商露珊需求版):词典/Echo/翻译官三产品独立输出——
 * 昨日量级|7日均±、优化词+T1/T2/T3 到榜及占比、上榜变动、分类榜排名、
 * 预警仅命中输出(掉T3≥5 或 掉T1≥3;昨日消耗较7日均涨≥20%)。
 */
async function asoBlock(u, ctx) {
  const d = await ctx.getAsoDaily();
  if (!d || !d.products.length) return null;
  const DISPLAY = { dict: '有道词典', echo: 'Echo', translator: '有道翻译官' };
  const lines = [];
  const signals = [];

  for (const p of d.products) {
    const name = DISPLAY[p.code] || p.name;
    const rows = d.ydRows.filter((r) => r.product_id === p.id);
    lines.push(`【${name}】`);
    if (!rows.length) { lines.push('  昨日量级:--(当日无数据)'); continue; }

    const ydVol = rows.reduce((s, r) => s + (Number(r.today_volume) || 0), 0);
    const week = d.weekRows.filter((r) => r.product_id === p.id);
    const avg7v = week.reduce((s, r) => s + (Number(r.today_volume) || 0), 0) / 7;
    const ydCost = rows.reduce((s, r) => s + (Number(r.cost_amount) || 0), 0);
    const avg7c = week.reduce((s, r) => s + (Number(r.cost_amount) || 0), 0) / 7;

    const ts = asoTierStats(rows);
    const tc = asoTierChanges(rows);
    const pp = (n) => (ts.optimized > 0 ? Math.round((n / ts.optimized) * 100) : 0);

    const bl = d.baselines.filter((b) => b.product_id === p.id);
    const rank = fmtRankDelta(bl[0]?.category_rank ?? null, bl[1]?.category_rank ?? null);

    lines.push(`  昨日量级:${ydVol.toLocaleString()}｜7日均:${Math.round(avg7v).toLocaleString()} ${avg7v > 0 ? (ydVol >= avg7v ? '✅高于均值' : '❌低于均值') : ''}`);
    lines.push(`  优化词:${ts.optimized}个｜T3到榜${ts.t3}(${pp(ts.t3)}%)｜T2到榜${ts.t2}(${pp(ts.t2)}%)｜T1到榜${ts.t1}(${pp(ts.t1)}%)`);
    // 上榜变动按净值展示(商露珊 2026-08-10 反馈:每层一个带符号净数,与前日到榜数直接对账);
    // 预警仍按"掉出数"(gross)判定——她的预警规格明确写的是掉出数量
    const net = (n) => { const v = tc[`up${n}`] - tc[`down${n}`]; return v > 0 ? `+${v}` : `${v}`; };
    lines.push(`  上榜变动:T1(${net(1)}),T2(${net(2)}),T3(${net(3)})`);
    lines.push(`  分类榜排名:${rank}`);

    // 预警仅命中输出
    if (tc.down3 >= 5 || tc.down1 >= 3) {
      lines.push(`  ⚠️预警[批量掉榜]:昨日掉出 T3 ${tc.down3} 个 / T1 ${tc.down1} 个`);
      signals.push({ sev: 2, text: `${name} 批量掉榜(掉T3 ${tc.down3}/掉T1 ${tc.down1})` });
    }
    if (avg7c > 0 && ydCost >= avg7c * 1.2) {
      const upPct = Math.round((ydCost / avg7c - 1) * 100);
      lines.push(`  ⚠️预警[成本异常]:昨日消耗 ${fmtYuan(ydCost)} 较 7 日均值上涨 ${upPct}%`);
      signals.push({ sev: 2, text: `${name} 消耗较 7 日均值上涨 ${upPct}%` });
    }
  }
  return { icon: '🍎', heading: 'ASO 业务(分产品)', lines, signals };
}

/**
 * CPS 运营版经营 KPI 块(刘姿婷/苏泽鸿需求):CPS GMV、学习会员GMV、本部门 GMV 总览,
 * 完成率 < 时间进度即⚠️并进结论。仅本部门,不跨部门。
 */
function cpsOpsKpiBlock(u, ctx) {
  // 经营 KPI 要 kpi.read：只持 CPS 权限的专项账号（cps_admin / cps_ops）不该从日报读到 KPI
  const access = accessOf(u);
  if (!access.permissions.includes('kpi.read')) return null;
  // 按 KPI 数据范围收窄（部门 / 本人范围只看本部门），不直接用全公司共享上下文
  const kpiWhere = (access.dataScopeType === 'all' || u.admin_account) ? {} : (u.dept_id ? { dept_id: u.dept_id } : { id: -1 });
  const lines = [];
  const signals = [];
  const sumInd = (name) => {
    const ks = ctx.kpis.filter((k) => k.indicator_name === name && Object.entries(kpiWhere).every(([col, v]) => k[col] === v));
    if (!ks.length) return null;
    return { t: ks.reduce((s, k) => s + Number(k.target), 0), a: ks.reduce((s, k) => s + Number(k.actual), 0) };
  };
  const push = (label, v) => {
    if (!v || (v.t <= 0 && v.a <= 0)) return;
    const r = pct(v.a, v.t);
    lines.push(`${label} ${fmtWan(v.a)}/${fmtWan(v.t)}(完成 ${r}% vs 进度 ${ctx.tp}%)${r >= ctx.tp ? '✅' : `⚠️落后 ${ctx.tp - r} 个百分点`}`);
    if (r < ctx.tp) signals.push({ sev: 2, text: `${label}完成 ${r}% 落后时间进度 ${ctx.tp - r} 个百分点` });
  };
  push('CPS GMV', sumInd('CPS GMV'));
  push('学习会员GMV', sumInd('学习会员GMV'));
  if (u.dept_id) {
    const dk = ctx.kpis.find((k) => k.indicator_name === 'GMV' && k.dept_id === u.dept_id);
    if (dk) push(`${ctx.deptName.get(u.dept_id) || '本部门'}GMV总览`, { t: Number(dk.target), a: Number(dk.actual) });
  }
  if (!lines.length) return null;
  return { icon: '💰', heading: `业务经营(${ctx.quarter} 时间进度 ${ctx.tp}%)`, lines, signals };
}

/**
 * 分渠道新签质量块(苏泽鸿需求):昨日出现新签的 渠道×SKU 汇报
 * 新签解约率与新签退款率,任一 ≥25% 预警并进结论。
 */
function cpsNewSignQualityBlock(u, ctx) {
  const scope = channelCpsScope(u);
  if (scope === false) return null;
  if (u.role === 'cps_channel_viewer' || u.cpsCountOnly === true) return null; // 只读观察者只看签约量
  const channelScoped = !!scope;
  let rows = ctx.cpsYesterday.filter((r) => Number(r.new_sign_count) > 0);
  if (scope) rows = rows.filter((r) => inCpsScope(scope, r));
  if (!rows.length) return null;

  const lines = [];
  const signals = [];
  const TH = 0.25;
  // 阈值是内部口径：渠道账号只看本渠道比率，不出现阈值标记与阈值数字（同 alertsBlock）。
  const mark = (v) => (!channelScoped && v >= TH ? '⚠️' : '');
  for (const r of rows.slice(0, 6)) {
    const rated = attachRates(r);
    const ch = ctx.cpsChannelName.get(r.channel_id) || `渠道${r.channel_id}`;
    const pd = ctx.cpsProductName.get(r.product_id) || `产品${r.product_id}`;
    const tr = Number(rated.new_terminate_rate) || 0;
    const rr = Number(rated.new_refund_rate) || 0;
    const bad = tr >= TH || rr >= TH;
    lines.push(`${ch} × ${pd}:新签 ${r.new_sign_count} 单 · 解约率 ${(tr * 100).toFixed(1)}%${mark(tr)} · 退款率 ${(rr * 100).toFixed(1)}%${mark(rr)}`);
    if (bad && !channelScoped) signals.push({ sev: 2, text: `${ch}×${pd} 新签${tr >= TH ? `解约率 ${(tr * 100).toFixed(0)}%` : ''}${tr >= TH && rr >= TH ? '、' : ''}${rr >= TH ? `退款率 ${(rr * 100).toFixed(0)}%` : ''}超 25% 阈值` });
  }
  if (rows.length > 6) lines.push(`…等 ${rows.length} 个渠道×SKU 有新签`);
  return { icon: '🆕', heading: `新签质量(昨日 ${ctx.yd},分渠道)`, lines, signals };
}

function cpsFlowLines(rows, rows7, label = '') {
  const sum = rows.reduce((x, r) => x + (Number(r.actual_amount) || 0), 0);
  const ns = rows.reduce((x, r) => x + (Number(r.new_sign_amount) || 0), 0);
  const rn = rows.reduce((x, r) => x + (Number(r.renewal_amount) || 0), 0);
  const avg7 = rows7.reduce((x, r) => x + (Number(r.actual_amount) || 0), 0) / 7;
  const lines = [
    `${label}昨日实收 ${fmtYuan(sum)} · 7日均 ${fmtYuan(avg7)}${avg7 > 0 ? (sum >= avg7 ? '(✅)' : `(⚠️低 ${Math.round((1 - sum / avg7) * 100)}%)`) : ''}`,
    `昨日构成:新签 ${fmtYuan(ns)} · 续费 ${fmtYuan(rn)}`,
  ];
  const signals = [];
  if (avg7 > 0 && sum < avg7 * 0.8) signals.push({ sev: 2, text: `CPS 昨日实收低于 7 日均值 ${Math.round((1 - sum / avg7) * 100)}%` });
  return { lines, signals, hasData: rows.length > 0 || rows7.length > 0 };
}

function cpsBlock(u, ctx) {
  const scope = channelCpsScope(u);
  if (scope === false) return null;
  // 只读观察者只看订单数：实收金额块不给
  if (u.role === 'cps_channel_viewer' || u.cpsCountOnly === true) return null;
  const channelScoped = !!scope;
  const rows = scope ? ctx.cpsYesterday.filter((r) => inCpsScope(scope, r)) : ctx.cpsYesterday;
  const rows7 = scope ? ctx.cps7.filter((r) => inCpsScope(scope, r)) : ctx.cps7;
  const { lines, signals, hasData } = cpsFlowLines(rows, rows7);
  if (!hasData) return null;
  return { icon: '💵', heading: channelScoped ? 'CPS 业务(本渠道)' : 'CPS 业务(你负责的重点)', lines, signals };
}

function companyKpiBlock(u, ctx) {
  const lines = [];
  const signals = [];
  const gmv = ctx.kpis.filter((k) => k.indicator_name === 'GMV' && isDeptInGmvTotal(k.dept_id));
  const t = gmv.reduce((s, k) => s + Number(k.target), 0);
  const a = gmv.reduce((s, k) => s + Number(k.actual), 0);
  const r = pct(a, t);
  if (t > 0 || a > 0) {
    lines.push(`部门GMV总计 ${fmtWan(a)}/${fmtWan(t)}(完成 ${r}% vs 进度 ${ctx.tp}%)${r >= ctx.tp ? '✅' : '⚠️'}`);
    if (r < ctx.tp) signals.push({ sev: 2, text: `GMV 总计完成 ${r}% 落后时间进度 ${ctx.tp - r} 个百分点` });
    for (const k of gmv) {
      const rr = pct(k.actual, k.target);
      lines.push(`  · ${ctx.deptName.get(k.dept_id) || '部门' + k.dept_id} ${fmtWan(k.actual)}/${fmtWan(k.target)}(${rr}%)${rr >= ctx.tp ? '✅' : '⚠️落后'}`);
      if (rr < ctx.tp) signals.push({ sev: 2, text: `${ctx.deptName.get(k.dept_id) || ''}GMV 完成 ${rr}% 落后进度` });
    }
  }
  for (const name of INDEPENDENT_KPI_SHOWN) {
    const ks = ctx.kpis.filter((k) => k.indicator_name === name);
    if (!ks.length) continue;
    const tt = ks.reduce((s, k) => s + Number(k.target), 0);
    const aa = ks.reduce((s, k) => s + Number(k.actual), 0);
    const rr = pct(aa, tt);
    lines.push(`  · ${name}(独立) ${fmtWan(aa)}/${fmtWan(tt)}(${rr}%)${rr >= ctx.tp ? '✅' : '⚠️落后'}`);
  }
  return { lines, signals };
}

function deptKpiBlock(u, ctx) {
  const lines = [];
  const signals = [];
  const ks = ctx.kpis.filter((k) => k.dept_id === u.dept_id && (Number(k.target) > 0 || Number(k.actual) > 0));
  for (const k of ks.slice(0, 5)) {
    const rr = pct(k.actual, k.target);
    lines.push(`${k.indicator_name} ${fmtWan(k.actual)}/${fmtWan(k.target)}(完成 ${rr}% vs 进度 ${ctx.tp}%)${rr >= ctx.tp ? '✅' : `⚠️落后 ${ctx.tp - rr} 个百分点`}`);
    if (k.indicator_name === 'GMV' && rr < ctx.tp) signals.push({ sev: 2, text: `${ctx.deptName.get(u.dept_id) || '本部门'}GMV 完成 ${rr}% 落后时间进度 ${ctx.tp - rr} 个百分点` });
  }
  return { lines, signals };
}

async function forecastLine(u, ctx) {
  const fc = await ctx.getForecast(isAdminRole(u) ? null : u.dept_id);
  const gmv = (fc?.indicators || []).find((i) => i.name === 'GMV');
  const fy = gmv?.achievement?.full_year;
  if (!fy) return null;
  const p50 = gmv.horizons?.find((h) => h.key === 'full_year')?.p50;
  // v10：累计实际已过全年目标 → 已锁定，写「已达成」而不是「达成概率 100%」
  if (fy.state === 'locked') return `全年GMV已达成：累计 ${fmtWan(fy.actual_ytd)}/目标 ${fmtWan(fy.target)} · 预测收官 ${fmtWan(p50)}`;
  return `全年GMV预测 ${fmtWan(p50)}/目标 ${fmtWan(fy.target)} · 达成概率 ${Math.round(fy.prob_pct)}%${fy.gap > 0 ? `(预计缺口 ${fmtWan(fy.gap)})` : '(预计达标✅)'}`;
}

async function projectsBlock(u, ctx) {
  const scope = projectScope(u);
  const projs = await Project.findAll({
    systemBypass: '日报按接收人的项目范围汇总未完成工作',
    where: inProjectPeriod({ ...scope, status: { [Op.ne]: '完成' } }, ctx.quarter, ctx.year),
    attributes: ['id', 'name', 'management_mode', 'progress_pct', 'status', 'updated_at'],
    raw: true,
  }).catch(() => []);
  if (!projs.length) return null;
  const staleDate = moment().subtract(3, 'days');
  const asoUser = hasAso(u);
  const pl = (await withProjectCycles(projs, { quarter: ctx.quarter, year: ctx.year })).map((p) => ({
    ...p,
    stale: toMoment(p.updated_at).isBefore(staleDate) ? moment().diff(toMoment(p.updated_at), 'days') : 0,
    star: asoUser && /aso/i.test(p.name || ''),
  })).sort((x, y) => (y.star - x.star) || ((y.status === '风险') - (x.status === '风险')) || (y.stale - x.stale));

  const lines = pl.slice(0, 6).map((p, i) =>
    `${i + 1}. ${String(p.name || '').slice(0, 34)} — ${projectProgressText(p)} · ${p.operating_status || p.status}${p.star ? ' ⭐' : ''}${p.status === '风险' ? ' 🔴风险' : ''}${p.stale ? ` · 停滞${p.stale}天⏸` : ''}`);
  if (pl.length > 6) lines.push(`…等 ${pl.length} 个进行中项目`);

  const riskN = pl.filter((p) => ['风险', '阻塞中'].includes(p.status) || p.operating_status === '需关注').length;
  const unknownN = pl.filter(p => p.management_mode === 'continuous' && p.operating_status === '待评估').length;
  const staleN = pl.filter((p) => p.stale).length;
  const signals = [];
  if (riskN) signals.push({ sev: 1, text: `${riskN} 个风险项目需介入` });
  if (staleN) signals.push({ sev: 3, text: `${staleN} 个项目停滞需推进` });
  if (unknownN) signals.push({ sev: 4, text: `${unknownN} 个运营项目待评估，请核对周期目标和检查点` });
  return { icon: '📁', heading: `项目进度(${pl.length} 个进行中${asoUser ? ',ASO 相关置顶' : ''})`, lines, signals, focus: riskN + staleN + unknownN };
}

async function actionsBlock(u) {
  // 没有 action_item.read 的账号（渠道商、ASO 专项等）不给行动项：标题里常带项目名、人名与经营数字
  const acts = accessOf(u).permissions.includes('action_item.read')
    ? await ActionItem.findAll({
      systemBypass: '日报仅汇总接收人本人的行动项',
      where: { owner_id: u.id, status: { [Op.in]: ['pending', 'in_progress'] } },
      attributes: ['title', 'due_date', 'priority'],
      order: [['due_date', 'ASC']],
      raw: true,
    }).catch(() => [])
    : [];
  const due = acts.filter((a) => a.due_date && toMoment(a.due_date).isBefore(moment().add(3, 'days').endOf('day')));
  if (!due.length) return { icon: '⏰', heading: null, lines: [], signals: [], focus: 0, total: acts.length };
  const overdue = due.filter((a) => toMoment(a.due_date).isBefore(moment())).length;
  const lines = due.slice(0, 4).map((a, i) =>
    `${i + 1}. ${String(a.title || '').slice(0, 34)} — 截止 ${toMoment(a.due_date).format('M/D')}${toMoment(a.due_date).isBefore(moment()) ? ' ⚠️已逾期' : ''}${a.priority ? ` · ${a.priority}` : ''}`);
  const signals = [];
  if (overdue) signals.push({ sev: 1, text: `${overdue} 个行动项已逾期` });
  if (due.length - overdue > 0) signals.push({ sev: 5, text: `${due.length - overdue} 个行动项临期` });
  return { icon: '⏰', heading: `行动项(${due.length})——按期收口`, lines, signals, focus: due.length, total: acts.length };
}

function alertsBlock(u, ctx, muted = new Set()) {
  let alerts = [];
  // 只读观察者不收运营预警（与 cpsAlertService / 每日提醒同一口径）
  if (accessOf(u).cpsCountOnly) return null;
  const scope = channelCpsScope(u);
  if (scope === false) return null;
  if (scope) alerts = ctx.openAlerts.filter((a) => inCpsScope(scope, a));
  else if (isAdminRole(u) || hasCpsOps(u)) alerts = ctx.openAlerts;
  if (muted.size) alerts = alerts.filter((a) => !muted.has(require('./cpsAlertService').__private.alertKey(a)));
  if (!alerts.length) return null;
  // 阈值是内部报警口径，不能给渠道侧看（2026-09-03 审计 S3）。
  // cpsAlertService 已在推送出口按内部组/渠道组分别脱敏，日报这条出口当时漏了：
  // 渠道账号每天都能从日报里读到「实际 X%（阈值 Y%）」。
  const showNumbers = !scope;
  const lines = alerts.slice(0, 4).map((c, i) => {
    const mv = Number(c.metric_value); const th = Number(c.threshold_value);
    const nums = showNumbers && Number.isFinite(mv) && Number.isFinite(th)
      ? ` — ${(mv * 100).toFixed(1)}%(阈值 ${(th * 100).toFixed(0)}%)` : '';
    return `${i + 1}. ${String(c.title || '').replace('[售后退款率监控] ', '')}${nums}`;
  });
  if (alerts.length > 4) lines.push(`…等 ${alerts.length} 条`);
  const worst = alerts.reduce((m, c) => Math.max(m, Number(c.metric_value) || 0), 0);
  // 渠道侧不显示具体数值（含结论行里的最高退款率）
  const signals = [{ sev: 4, text: `CPS ${alerts.length} 条预警待处理${showNumbers && worst > 1 ? `(最高退款率 ${(worst * 100).toFixed(0)}%,建议优先核查)` : ''}` }];
  return { icon: '📉', heading: `CPS 预警(${alerts.length})——建议核查渠道售后`, lines, signals, focus: alerts.length };
}

/* ================= 组装 ================= */

/**
 * 日报「预测告警」块的取数窗口起点（2026-09-04 M3）。
 * 预测评估 18:30 **每天**跑，日报只在**工作日** 09:40：窗口若固定为「昨天 00:00」，
 * 周五 18:30 与周六 18:30 建的事件在周一 09:40 已经落在窗口之外，永远进不了任何一份日报。
 * 规则：从「上一个工作日 00:00」起（按法定节假日与调休日历）：周一取上周五，
 * 长假后第一天取节前最后一个工作日，覆盖期间每一晚的评估。非工作日被手动触发时同理，不留缝。
 * @returns {{start: Date, days: number}} days = 窗口覆盖的自然日数（用于标题「近 N 日」）
 */
function forecastAlertWindowStart(now = new Date()) {
  const m = moment(now).startOf('day');
  const prev = moment(previousWorkday(m.format('YYYY-MM-DD')), 'YYYY-MM-DD').startOf('day');
  return { start: prev.toDate(), days: m.diff(prev, 'days') };
}

/**
 * 当日预测告警块：把上午实时产生（只落站内）的预测告警合并进日报，作为唯一的外发出口。
 * 去重规则与预测周报一致：同一指标只留一条，公司口径优先——否则同一问题会在
 * 「公司/部门 × 多条规则」下重复四五遍（今早实测：3 个问题刷出 12 条）。
 */
async function forecastAlertsBlock(u, ctx) {
  // 推送目标只决定「发给谁」：内容仍要这个账号真的看得到经营数据（专项账号 / 渠道账号不发）
  if (!pushTargetService.isTargetUser(u) || !accessOf(u).permissions.includes('dashboard.read')) return null;
  const { ForecastAlertEvent } = require('../models');
  // 窗口从「昨天 00:00」起（2026-09-03 复审 H1）：预测评估在每天 18:30 跑、只落站内，
  // 日报是次日 09:40。按「今天 00:00」取，昨晚 18:30 建的事件永远进不了任何一份日报——
  // 预测告警从此没有外发出口。改成昨天 00:00 起，每条事件恰好进一份日报（次日那份），
  // 第三天的窗口已经越过它，不会重复。周一的起点见 forecastAlertWindowStart（上周五 00:00）。
  const { start: dayStart, days: windowDays } = forecastAlertWindowStart(ctx && ctx.now ? ctx.now : new Date());
  const where = { status: 'open', created_at: { [Op.gte]: dayStart } };
  if (accessOf(u).dataScopeType !== 'all') {
    if (!u.dept_id) return null;
    where[Op.or] = [{ scope_type: 'dept', scope_id: u.dept_id }];
  } else if (isChannel(u)) {
    return null; // 叠加单渠道的全局账号不接收公司级预测摘要
  }
  const muted = await alertMemory.activeMuteKeys(u.id);
  const rows = (await ForecastAlertEvent.findAll({ where, order: [['created_at', 'DESC']], raw: true }))
    .filter((a) => !muted.has(`forecast:${a.rule_code}:${a.scope_type}:${a.scope_id}:${a.indicator}`));
  if (!rows.length) return null;

  const byInd = new Map();
  for (const a of rows) {
    const prev = byInd.get(a.indicator);
    if (!prev || (a.scope_type === 'company' && prev.scope_type !== 'company')) byInd.set(a.indicator, a);
  }
  const uniq = Array.from(byInd.values());
  const crit = uniq.filter((a) => a.level === 'critical');
  const warn = uniq.filter((a) => a.level !== 'critical');
  const lines = [];
  crit.forEach((a) => lines.push(`🔴 ${a.indicator}：${String(a.message || a.title).replace(/^\[[^\]]+\]\s*/, '').slice(0, 60)}`));
  warn.forEach((a) => lines.push(`🟡 ${a.indicator}：${String(a.message || a.title).replace(/^\[[^\]]+\]\s*/, '').slice(0, 60)}`));
  const signals = crit.length ? [{ sev: 1, text: `${crit.length} 项预测告急` }] : (warn.length ? [{ sev: 2, text: `${warn.length} 项预测预警` }] : []);
  const span = windowDays === 1 ? '近一日' : `近 ${windowDays} 日`;
  return { icon: '📈', heading: `预测告警(${span} ${uniq.length} 项，原始 ${rows.length} 条已去重)`, lines, signals, focus: uniq.length };
}

/**
 * 异动哨兵摘要 —— 只给管理员（用户明确要求「先推我一人，验证后再说」）。
 * 简报正文由哨兵自己折叠去重，这里只取最狠的三条 + 一句总量交代，
 * 详情让人点进研究台 —— 日报是索引，不是全文。
 */
function sentinelBlock(u, ctx) {
  // 哨兵是全渠道投流数据：要 CPS 内部经营权限（渠道口径的账号不发全公司哨兵）
  if (!pushTargetService.isTargetUser(u) || !hasCpsOps(u)) return null;
  const r = ctx.sentinel;
  if (!r) return null;
  if (r.no_data) {
    return {
      icon: '🛰',
      heading: '连包投流哨兵',
      lines: [`⚠️ ${r.date} 全渠道零回传，无数据可检测（最后有数据：${r.last_data_date || '无'}）`],
      signals: [{ sev: 1, text: 'CPS 零回传' }],
      focus: 1,
    };
  }
  const { folded, stale, blank, ongoing } = cpsSentinelService.splitReport({ ...r, anomalies: r.anomalies || [] }, ctx.sentinelKnown || null);
  const blankNames = blank.map((b) => b.metric_label);
  const missed = ctx.sentinelMissed || [];
  if (!folded.length && !stale.length && !blankNames.length
    && !(r.upcoming_intel || []).length && !missed.length && !ongoing.length) return null;

  const fm = cpsSentinelService._internal.fmtMetric;
  const lines = folded.slice(0, 3).map((a) => {
    if (a.kind === 'concentration') {
      return `📊 ${a.scope} 渠道份额 ${a.value}%（常态 ${a.baseline}%，${a.shift_pp > 0 ? '+' : ''}${a.shift_pp}pp）`;
    }
    const arrow = a.direction === 'up' ? '↑' : '↓';
    const days = a.kind === 'persistent' ? `已 ${a.persist_days} 天 · ` : '';
    return `🔴 ${a.scope}｜${a.metric_label} ${arrow}${Math.abs(a.pct_change)}%（${days}最新 ${fm(a.metric, a.value)}，常态 ${fm(a.metric, a.baseline)}）`;
  });
  if (folded.length > 3) lines.push(`…另有 ${folded.length - 3} 条，详见「连包投流 · 投流研究 · 异动哨兵」`);
  if (missed.length) {
    const span = missed.length === 1 ? missed[0].date.slice(5) : `${missed[0].date.slice(5)}～${missed[missed.length - 1].date.slice(5)}`;
    const items = missed.flatMap((m) => m.anomalies.map((a) => `${m.date.slice(5)} ${a.scope}${a.metric_label}${a.direction === 'up' ? '↑' : '↓'}${Math.abs(a.pct_change)}%`));
    lines.push(`📅 休息日补查（${span}）单日异动 ${items.length} 项：${items.slice(0, 3).join('；')}${items.length > 3 ? ' 等' : ''}`);
  }
  for (const st of stale.slice(0, 2)) {
    lines.push(`⚠️ 数据断供：${st.channel}（最后回传 ${st.last_date || '从未'}${st.days != null ? `，已 ${st.days} 天` : ''}）`);
  }
  if (blankNames.length) lines.push(`⚠️ 字段空白：${blankNames.join('、')}（依赖它的分析都算不出来）`);
  // 生效倒计时排在异动之后：异动是「已经发生」，倒计时是「还来得及准备」
  for (const it of (r.upcoming_intel || []).slice(0, 3)) {
    const when = it.days_left <= 0 ? '今日生效' : `${it.days_left} 天后生效`;
    lines.push(`⏳ [${it.type_label}${it.impact_level === 'high' ? '·高影响' : ''}] ${it.title} —— ${when}`);
  }
  const ongoingText = cpsSentinelService.ongoingLine(ongoing);
  if (ongoingText) lines.push(`🔁 ${ongoingText}`);

  return {
    icon: '🛰',
    heading: `连包投流哨兵（${r.date}）`,
    lines,
    signals: folded.length ? [{ sev: 1, text: `投流 ${folded.length} 项新异动` }] : [],
    focus: folded.length,
  };
}

/**
 * 业务负责人视角（2026-10 主动能力 P0-1）：公司级视角只属于公司级负责人（推送目标账号）。
 * 其余管理员账号（重复的 admin、兼 CPS 负责人的管理员）按其实际负责的业务出日报——
 * 视作普通成员，再叠加 cps_role / aso_role / 项目归属；不再每人一份全公司日报。
 */
function ownerView(u, ctx) {
  if (pushTargetService.isTargetUser(u)) return u;
  // 显式配置的部门负责人（可为管理员角色，如运营组刘姿婷）→ 按该部门经理视角出日报。
  // 只改「看哪个部门」：权限仍取账号真实权限。伪造 role='dept_manager' 会让没有 project.read / kpi.read 的
  // 账号（ASO 专项、渠道商等）凭空拿到部门经营数据与项目名。
  const managed = ctx && ctx.managedDept && ctx.managedDept.get(Number(u.id));
  if (managed) {
    // 只有本身就能读项目与 KPI 的内部账号才按部门经理视角出数；
    // 外部角色（渠道商、ASO / CPS 专项）缺这些权限，不因负责人配置凭空获得部门经营数据与项目名
    if (require('../utils/recipientEligibility').canBeDeptManager(u)) {
      return { ...u, role: 'dept_manager', dept_id: managed, managedDeptId: managed, admin_account: isAdminRole(u) || undefined };
    }
    return u;
  }
  if (isAdminRole(u)) return { ...u, role: 'dept_staff', admin_account: true };
  return u;
}

async function buildDailyReport(rawUser, ctx) {
  const u = ownerView(rawUser, ctx);
  const blocks = [];
  // 专属业务置顶
  if (hasAso(u)) { const b = await asoBlock(u, ctx); if (b) blocks.push(b); }
  if (!isAdminRole(u) && hasCpsOps(u)) { const b = cpsOpsKpiBlock(u, ctx); if (b) blocks.push(b); }
  if ((!isAdminRole(u) && hasCpsOps(u)) || isChannel(u)) { const b = cpsBlock(u, ctx); if (b) blocks.push(b); }
  // 新签质量:CPS 运营/管理员看全部,渠道账号看本渠道(内部按 scope 收窄)
  if (isAdminRole(u) || hasCpsOps(u) || isChannel(u)) {
    const b = cpsNewSignQualityBlock(u, ctx); if (b) blocks.push(b);
  }

  // 经营数据(管理员/经理)
  const biz = { icon: '💰', heading: null, lines: [], signals: [] };
  if (isAdminRole(u)) {
    const c = companyKpiBlock(u, ctx);
    biz.lines.push(...c.lines); biz.signals.push(...c.signals);
    // 全渠道 CPS 流水只给 CPS 内部经营角色（渠道口径的账号不发全公司流水）
    if (hasCpsOps(u)) {
      const flow = cpsFlowLines(ctx.cpsYesterday, ctx.cps7, 'CPS ');
      if (flow.hasData) { biz.lines.push(flow.lines[0]); biz.signals.push(...flow.signals); }
    }
    biz.heading = `公司经营(${ctx.quarter} 时间进度 ${ctx.tp}%)`;
  } else if (isMgr(u)) {
    const d = deptKpiBlock(u, ctx);
    biz.lines.push(...d.lines); biz.signals.push(...d.signals);
    biz.heading = `部门经营(${ctx.deptName.get(u.dept_id) || ''}·${ctx.quarter} 进度 ${ctx.tp}%)`;
  }
  if (biz.heading && (isAdminRole(u) || isMgr(u))) {
    const fl = await forecastLine(u, ctx);
    if (fl) biz.lines.push(fl);
  }
  if (biz.heading && biz.lines.length) blocks.push(biz);

  // 当日预测告警（唯一外发出口；实时告警只落站内）
  const fa = await forecastAlertsBlock(u, ctx); if (fa) blocks.push(fa);
  const companyTarget = pushTargetService.isTargetUser(u) && require('../utils/recipientEligibility').canReadCompanyDigest(rawUser);
  if (companyTarget) {
    // 不用 raw：raw 查询给的是 '2026-09-22 01:40:00.123 +00:00' 字符串，塞进 Op.gt 后 sequelize 会退回
    // moment 解析并在每次进程启动后打一条弃用告警（2026-09-23 日志 8 次）。模型实例上是真正的 Date。
    const previous = await Notification.findOne({ where: { user_id: u.id, type: 'work_reminder' }, order: [['created_at', 'DESC']], attributes: ['created_at'] });
    const since = previous?.created_at instanceof Date && !Number.isNaN(previous.created_at.getTime())
      ? previous.created_at
      : moment().subtract(7, 'days').toDate();
    const extra = await Notification.findAll({
      where: { user_id: u.id, access_fingerprint: require('../utils/accessFingerprint').accessFingerprint(rawUser),
        type: { [Op.in]: ['cps_alert', 'digest'] }, created_at: { [Op.gt]: since }, data_json: { [Op.like]: '%"summary_extra":true%' } },
      order: [['created_at', 'DESC']], limit: 10, attributes: ['title', 'body'], raw: true,
    });
    if (extra.length) blocks.push({ icon: '📌', heading: '待阅业务通知', lines: [...new Map(extra.map(r => [r.title, `${r.title}：${String(r.body || '').slice(0, 180)}`])).values()].slice(0, 3), signals: [] });
  }
  const sb = sentinelBlock(u, ctx); if (sb) blocks.push(sb);

  // 周一：附带经营预测周报的核心三条（周报本身不再单独 POPO 广播，避免与日报叠加成两条）
  if (companyTarget && isFirstWorkdayOfWeek()) {
    try {
      const fd = require('./forecastDigestService');
      const d = await fd.buildDigest();
      const lines = fd._internal.digestLines(d);
      if (lines.length) blocks.push({ icon: '🧭', heading: '经营预测周报（核心指标）', lines, signals: [] });
    } catch (e) { /* 周报生成失败不影响日报 */ }
  }

  // 项目/行动项/预警
  const pj = await projectsBlock(u, ctx); if (pj) blocks.push(pj);
  const ac = await actionsBlock(u); if (ac.heading) blocks.push(ac);
  const muted = await alertMemory.activeMuteKeys(u.id);
  if (isAdminRole(u) || (hasCpsOps(u) && !blocks.some((b) => b.icon === '📉'))) {
    const al = alertsBlock(u, ctx, muted); if (al) blocks.push(al);
  } else if (isChannel(u)) {
    const al = alertsBlock(u, ctx, muted); if (al) blocks.push(al);
  }

  // 主动能力（2026-10）：本周体检 / 本周新商机 / 商机待跟进（按项目负责人）
  if (!isChannel(u)) {
    try {
      const extra = await require('./proactiveDigestBlocks').buildBlocks(u, ctx, { projectScope: projectScope(u) });
      blocks.push(...extra);
    } catch (e) { console.error('[工作日报] 主动能力板块失败(不影响其余):', e.message); }
  }

  // 读库失败（M1）：置顶「数据不全」，参与结论与需关注计数，绝不因读失败判成「今日正常」
  const dg = degradedBlock(u, ctx); if (dg) blocks.unshift(dg);

  // 结论:全模块信号按严重度排序
  const signals = blocks.flatMap((b) => b.signals || []).sort((a, b) => a.sev - b.sev);
  const conclusion = signals.length ? signals.slice(0, 4).map((s) => s.text).join(';') : '经营与项目节奏正常,保持推进';
  const focus = (pj?.focus || 0) + (ac?.focus || 0) + (blocks.find((b) => b.icon === '📉')?.focus || 0) + (fa?.focus || 0) + (dg?.focus || 0);

  // POPO 文本
  const wd = ['日', '一', '二', '三', '四', '五', '六'][new Date().getDay()];
  const L = [];
  L.push(`📋 每日工作日报 · ${moment().format('M/D')}(周${wd})`);
  L.push(`👤 ${u.name || u.username} | ${roleBadge(u, ctx.deptName.get(u.dept_id))}${focus ? ` | 需关注 ${focus} 项` : ''}`);
  L.push(DIV);
  L.push(`🎯 ${conclusion}`);
  L.push(DIV);
  for (const b of blocks) {
    L.push(`${b.icon} ${b.heading}`);
    for (const line of b.lines) L.push(`  ${line}`);
  }
  if (!blocks.length) L.push('今日名下暂无在办事项,有新预警系统会第一时间提醒你');
  if (ac && !ac.heading && ac.total > 0) L.push(`⏰ 行动项:${ac.total} 个在办,均未临期✅`);
  L.push(DIV);
  L.push('▶ 处理入口:登录系统查看与处理');
  const popoText = L.join('\n');

  // 邮件 HTML(同构分区)
  const emailService = require('./emailService');
  const emailHtml = emailService.renderBasicEmail({
    title: `每日工作日报 · ${moment().format('M/D')}(周${wd})`,
    level: signals.some((s) => s.sev === 1) ? 'warning' : 'info',
    paragraphs: [`${u.name || u.username}(${roleBadge(u, ctx.deptName.get(u.dept_id))})`, `🎯 ${conclusion}`],
    sections: blocks.map((b) => ({ heading: `${b.icon} ${b.heading}`, items: b.lines })),
    footerNote: '每个工作日 9:40 自动发送;可在系统「通知偏好」中调整通道或退订。',
  });

  // 站内摘要
  const inappBody = `🎯 ${conclusion}\n${blocks.map((b) => `${b.icon} ${b.heading}`).join('、')}`;

  return { focus, conclusion, popoText, emailHtml, inappBody, signalCount: signals.length, blockCount: blocks.length, managedDeptId: u.managedDeptId };
}

// 标题只看 focus 会漏掉 KPI 落后 / CPS 低于均值这类经营信号：10 月有 43 条标题写「今日正常」、
// 正文却列着问题。没有待办但有信号时如实说「有信号」。
function dailyTitle(rep) {
  if (rep.focus) return `每日工作日报 · ${rep.focus} 项需关注`;
  if (rep.signalCount) return `每日工作日报 · ${rep.signalCount} 条经营信号`;
  return '每日工作日报 · 今日正常';
}

/**
 * 「今日正常」降噪（2026-10 主动能力 P0-1）：无信号的日报谁该收？
 *  - 渠道账号（cps_channel_user / viewer）：一律不发——30 天 19 条「今日正常」0 已读；
 *  - 名下什么都没有（零板块）：不发；
 *  - 其余人：有信号照发；无信号只发给公司级负责人（推送目标，他每天在读）与本人订阅了每日摘要的人
 *    （通知偏好 daily_summary_opt_in；想天天收的人自己打开即可恢复）。
 * 返回 null = 发；返回字符串 = 跳过原因。
 */
function suppressReason(u, rep, pref = {}) {
  if (!rep) return 'no_report';
  const channel = ['cps_channel_user', 'cps_channel_viewer'].includes(u.role) || u.cps_role === 'channel_user';
  if (rep.signalCount > 0) return null;
  if (channel) return 'channel_no_signal';
  // 本人订阅了每日摘要 / 公司级负责人：照发（订阅是明确意愿）
  if (pref.daily_summary_opt_in || pushTargetService.isTargetUser(u)) return null;
  if (!rep.blockCount) return 'nothing_owned';
  return 'no_signal';
}

/* ================= 推送与定时 ================= */
// 进程内互斥（2026-09-04 M10）：cron 09:40 与管理员「立即推送」撞车、或 push-now 连点两次时，
// 两轮 pushDailyWorkReminders 会同时跑到「查当日是否已发」→ 都查到没有 → 全员各发两遍。
// notifications 没有 (user_id, type, day) 唯一键，「查后写」在并发下必然重复。
// 同一时刻只允许一轮在跑，后来者复用同一个 Promise（拿到同一份统计），不再另起一轮；
// 轮内落库前对每个人再查一次（二次校验），挡住 buildDailyReport 期间被别的路径写入的情况。
let dailyPushInFlight = null;
async function pushDailyWorkReminders() {
  if (dailyPushInFlight) {
    console.log('[工作日报] 已有一轮推送在进行，复用其结果');
    return dailyPushInFlight;
  }
  dailyPushInFlight = pushDailyWorkRemindersOnce().finally(() => { dailyPushInFlight = null; });
  return dailyPushInFlight;
}

async function hasWorkReminderSince(userId, since) {
  const row = await Notification.findOne({
    where: { user_id: userId, type: 'work_reminder', created_at: { [Op.gte]: since } },
    attributes: ['id'], raw: true,
  });
  return !!row;
}

async function pushDailyWorkRemindersOnce() {
  const stats = { pushed: 0, skipped: 0, filtered: 0, popo: 0, emailed: 0 };
  const users = await User.findAll({
    where: { status: 'active', role: { [Op.notIn]: EXCLUDED_ROLES } },
    attributes: require('../utils/recipientEligibility').USER_ATTRS,
    raw: true,
  });
  const dayStart = moment().startOf('day').toDate();
  // ctx（含 90 天哨兵全表扫描）按需构建：补发轮次里若人人都已发过，一次也不该扫
  let ctx = null;
  const getCtx = async () => { if (!ctx) ctx = await buildRunContext(); return ctx; };
  const { hasFailedDailySummary } = require('./popoDeliveryService');
  const retriedEmails = new Set();

  // 每人每天一封：同一个人若有多个账号（如 admin 与 yuanbo 都是袁博），只让第一个账号外发
  // 邮件/POPO/推送，其余账号仅落站内。以「生效邮箱」判定是不是同一个人。
  const { NotificationPreference } = require('../models');
  const prefs = await NotificationPreference.findAll({ attributes: ['user_id', 'email', 'daily_summary_opt_in'], raw: true });
  const prefEmail = new Map(prefs.map((p) => [p.user_id, (p.email || '').trim().toLowerCase()]));
  const prefOptIn = new Map(prefs.map((p) => [p.user_id, p.daily_summary_opt_in === true || p.daily_summary_opt_in === 1]));
  const today = todayString();
  if (suppressedToday.day !== today) { suppressedToday.day = today; suppressedToday.ids = new Set(); }
  const digestQueue = [];
  const fullUsers = await User.findAll({ where: { id: { [Op.in]: users.map((x) => x.id) } }, attributes: ['id', 'email', 'name'], raw: true });
  const userEmail = new Map(fullUsers.map((x) => [x.id, (prefEmail.get(x.id) || x.email || '').trim().toLowerCase()]));
  const userName = new Map(fullUsers.map((x) => [x.id, (x.name || '').trim()]));
  const sentPerson = new Set();
  const personKey = (id) => userEmail.get(id) || (userName.get(id) ? `name:${userName.get(id)}` : null);

  for (const u of users) {
    try {
      if (await hasWorkReminderSince(u.id, dayStart)) {
        // 站内已落，但当天 POPO 外发明确失败（65611 冷启动 / token 刷新失败等）时只补外发一次，
        // 不再落站内。此前「已发」只看站内行，POPO 一失败当天就永久静默，收件人看到的和
        // 「今天没事」一模一样（2026-09-11 审计）。
        const email = userEmail.get(u.id);
        if (email && !retriedEmails.has(email) && await hasFailedDailySummary(email)) {
          retriedEmails.add(email);
          const rep = await buildDailyReport(u, await getCtx());
          const r = await notificationService.notify([u.id], {
            expectedAccess: require('../utils/accessFingerprint').accessFingerprint(u),
            managedDeptId: rep.managedDeptId,
            type: 'work_reminder', externalOnly: true, channels: ['popo'], level: 'info',
            title: dailyTitle(rep),
            body: rep.inappBody, link: '/week', popo: { content: rep.popoText },
          });
          stats.popo += r.popo || 0;
          stats.retried = (stats.retried || 0) + 1;
        }
        stats.skipped++; continue;
      }
      // 当天已判定「无信号不发」的人，补发轮次不再重建日报（重查询）
      if (suppressedToday.ids.has(u.id)) { stats.suppressed = (stats.suppressed || 0) + 1; continue; }

      // 日报逻辑（2026-10 起）：有信号必发；无信号按 suppressReason 降噪（渠道账号/名下无事/未订阅）
      const rep = await buildDailyReport(u, await getCtx());
      const skip = suppressReason(u, rep, { daily_summary_opt_in: prefOptIn.get(u.id) });
      if (skip) {
        suppressedToday.ids.add(u.id);
        stats.suppressed = (stats.suppressed || 0) + 1;
        if (!['cps_channel_user', 'cps_channel_viewer'].includes(u.role)) digestQueue.push(u);
        continue;
      }
      // 二次校验：buildDailyReport 是秒级重查询，期间若已被别的路径发过，这里再挡一次
      if (await hasWorkReminderSince(u.id, dayStart)) { stats.skipped++; continue; }
      digestQueue.push(u);
      const pk = personKey(u.id);
      const externalAllowed = !pk || !sentPerson.has(pk);
      if (pk) sentPerson.add(pk);
      const r = await notificationService.notify([u.id], {
        expectedAccess: require('../utils/accessFingerprint').accessFingerprint(u),
        managedDeptId: rep.managedDeptId,
        type: 'work_reminder',
        // 同一个人的第二个账号只落站内，不再重复外发
        channels: externalAllowed ? undefined : ['inapp'],
        level: 'info',
        // 为什么是我：目标账号=负责人；其余由通知中枢按部门负责人关系推断（manager / owner）
        reason: pushTargetService.isTargetUser(u) ? 'owner' : null,
        digestKey: 'work_reminder:daily',
        title: dailyTitle(rep),
        body: rep.inappBody,
        link: '/week',
        collapseId: `work_reminder_${u.id}`,
        popo: { content: rep.popoText },
        email: {
          subject: `【增长系统】每日工作日报 ${moment().format('M/D')}${rep.focus ? ` · ${rep.focus} 项需关注` : ''}`,
          html: rep.emailHtml,
        },
      });
      if (r.inapp > 0) stats.pushed++;
      else stats.filtered++;
      stats.popo += r.popo || 0;
      stats.emailed += r.emailed || 0;
    } catch (e) {
      console.error(`[工作日报] 用户 ${u.id} 推送失败(已忽略):`, e.message);
    }
  }
  console.log(`[工作日报] 完成: 站内 ${stats.pushed}、POPO ${stats.popo}、邮件 ${stats.emailed}、当日已推跳过 ${stats.skipped}（其中补发外发 ${stats.retried || 0}）、无信号降噪 ${stats.suppressed || 0}、偏好过滤 ${stats.filtered}`);
  // AI 个人提醒与日报同批生成（2026-10 P0-4）：每人每天一份、缓存到当天结束；
  // 放在日报全部发完之后串行跑，LLM 慢也不拖日报。失败只记日志，驾驶舱打开时仍会按规则版兜底。
  if (digestQueue.length) {
    stats.digests = await prewarmPersonalDigests(digestQueue).catch((e) => {
      console.error('[工作日报] AI 个人提醒批量生成失败(已忽略):', e.message);
      return 0;
    });
  }
  return stats;
}

// 当天被降噪的人（进程内；重启后会重算一次，结果相同）
const suppressedToday = { day: null, ids: new Set() };

async function prewarmPersonalDigests(users) {
  const digest = require('../ai/services/aiPersonalDigestService');
  if (!digest.isEnabled()) return 0;
  let n = 0;
  for (const u of users) {
    const currentUser = digest.accessContextForUser(u);
    if (!currentUser) continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      await digest.generateForUser(currentUser, { batch: true });
      n += 1;
    } catch (e) {
      console.error(`[AI 个人提醒] 用户 ${u.id} 批量生成失败(已忽略):`, e.message);
    }
  }
  return n;
}

/** 本周第一个工作日（通常是周一；周一放假则顺延），预测周报的核心三条跟这一天的日报走。 */
function isFirstWorkdayOfWeek(today = todayString()) {
  if (!isWorkday(today)) return false;
  return moment(previousWorkday(today)).isoWeek() !== moment(today).isoWeek();
}

// 定时按自然日触发，是否发送由节假日日历决定：法定假日与周末不发，调休上班日照发。
const skipNonWorkday = (label) => {
  if (isWorkday(todayString())) return false;
  console.log(`[工作日报] ${todayString()} 非工作日（周末或法定节假日），跳过${label}`);
  return true;
};

// 09:40 定时与启动补偿共用同一个去重键（L8）：safeCron 对一天一次的表达式按「表达式:业务日」落 scheduled_runs，
// 补偿走 cron.runOnce(同一个键) 就和定时任务互斥——部署恰在 09:40 前后时不会两轮并发跑 pushDailyWorkReminders。
const DAILY_CRON = '40 9 * * *';

async function dailyCronJob() {
  // 节假日日历自检（H5）：每天跑一次（含周末），12 月起下一年缺失或仍是预填就告警；先于工作日判断
  try { require('../utils/cnHolidays').checkNextYearCalendar(); }
  catch (e) { console.error('[节假日] 日历自检失败(已忽略):', e.message); }
  if (skipNonWorkday('每日推送')) return;
  console.log('[工作日报] 开始每日推送...');
  try { await pushDailyWorkReminders(); }
  catch (err) {
    // 日报是覆盖面最广的一条主动链路，它整条失败时必须有人知道（2026-09-03 审计 S2）。
    // 原来只写 console.error —— 生产上没人盯 pm2 日志，等于静默。
    console.error('[工作日报] 推送失败:', err.message);
    require('./adminAlertService')
      .notifyAdmin('work_reminder_failed', '每日工作日报推送失败', `今天的日报没有发出去：${err.message}`)
      .catch((e) => console.error('[工作日报] 管理员告警未送达:', e.message));
  }
}

/** 启动补偿：09:40 之后、18:00 之前的工作日才补；走与定时任务同一个 runOnce 键，当天已跑过就跳过。 */
async function startupCompensation(now = moment(), today = todayString()) {
  const past = now.isAfter(now.clone().startOf('day').add(9, 'hours').add(40, 'minutes'));
  const before18 = now.hour() < 18; // 晚间部署不补推,避免打扰
  if (!isWorkday(today) || !past || !before18) return { skipped: 'window' };
  console.log('[工作日报] 启动补偿检查...');
  return cron.runOnce(DAILY_CRON, dailyCronJob);
}

function initWorkReminderCron() {
  cron.schedule(DAILY_CRON, dailyCronJob, { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });

  // 补发轮次（2026-09-11 审计）：只对当天 POPO 明确失败的人重试外发；已发过的人只是一次
  // 廉价的站内行查询 + 账本查询，不重建 ctx。
  cron.schedule('10 12,15 * * *', async () => {
    if (skipNonWorkday('补发轮次')) return;
    try { await pushDailyWorkReminders(); }
    catch (err) { console.error('[工作日报] 补发轮次失败:', err.message); }
  }, { timezone: 'Asia/Shanghai', recoverMissedExecutions: true });  // 幂等：已发过的人只做两次廉价查询

  setTimeout(async () => {
    try { await startupCompensation(); }
    catch (err) { console.error('[工作日报] 启动补偿失败:', err.message); }
  }, 4 * 60 * 1000);

  const year = todayString().slice(0, 4);
  if (!hasCalendar(year)) console.warn(`[工作日报] 缺少 ${year} 年法定节假日日历，暂按周一至周五发送；请在 utils/cnHolidays.js 或 CN_HOLIDAYS_FILE 补充`);
  console.log('[工作日报] 定时任务已注册（工作日 09:40 + 12:10/15:10 补发 + 启动补偿，按法定节假日日历跳过休息日）');
}

module.exports = {
  buildRemindersForUser,
  buildDailyReport,
  pushDailyWorkReminders,
  initWorkReminderCron,
  EXCLUDED_ROLES,
  _internal: {
    projectScope, roleBadge, cpsFlowLines, buildRunContext, fmtWan, pct, dailyTitle,
    asoTierStats, asoTierChanges, fmtRankDelta, cpsOpsKpiBlock, cpsNewSignQualityBlock, sentinelBlock,
    buildRunContext, buildDailyReport, forecastAlertsBlock, forecastAlertWindowStart,
    missedSentinelDays, isFirstWorkdayOfWeek,
    ownerView, suppressReason, suppressedToday, channelCpsScope,
    degradedBlock, recordDegraded, dailyCronJob, startupCompensation, DAILY_CRON,
  },
};
