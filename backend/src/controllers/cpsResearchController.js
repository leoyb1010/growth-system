/**
 * 连包投流研究台 · 台账读写
 * ------------------------------------------------------------------
 * 覆盖：支付通道档案 / 流量场档案 / 渠道画像 / 投流日表 / 结算对账 / 情报流 / 续费 cohort。
 * 全部为新表的 CRUD，不触碰任何既有 CPS 表。
 *
 * 权限：
 *   · 读：cps.read（渠道账号能读，但敏感列被抹掉，见 SENSITIVE_FIELDS）
 *   · 写：cps.admin（渠道账号一律不可写研究台）
 * 敏感列（冲量、消耗、留成比例、CPA 区间）只对管理员与指定负责人可见 ——
 * 这些数字暴露给渠道等于把我们的成本底牌和对冲策略摊开。
 */
const { Op } = require('sequelize');
const {
  CpsPayChannel, CpsIntelFeed, CpsComplaint, CpsChannel, CpsProduct, CpsRenewalCohort,
} = require('../models');
const { success, error } = require('../utils/response');
const { logAudit } = require('../services/auditLogService');
const pushTargetService = require('../services/pushTargetService');
const { SENSITIVE_USERNAMES, canSeeCpsSensitive } = require('../utils/cpsAccess');

// 我方留成默认比例。通道档案里 our_share_rate 为空时取此值。
const DEFAULT_OUR_SHARE = 0.30;

/**
 * 查询参数数值守卫（2026-09-02 审计 M-6）。
 * `Number(req.query.x)` 对 'abc' / '' / '1e999' 分别得 NaN / 0 / Infinity，
 * 这三种值进 where 或 limit 都会变成难查的 500（NaN 在 SQLite 上报「no such column: NaN」）。
 * toPositiveInt：不是正整数就返回 null，由调用方决定 400 还是当未传。
 */
function toPositiveInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

/** 分页大小：非法值回默认，超界收到 [1, max]，杜绝负 limit / Infinity limit。 */
function clampPageSize(value, fallback, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), max);
}

/** 敏感字段：非授权用户读取时抹成 null，而不是整行不给 —— 结构一致前端才好渲染。 */
const SENSITIVE_FIELDS = {
  cps_pay_channels: ['our_share_rate', 'fee_rate'],
};

/**
 * 能否看敏感列。按用户当面确认的名单：管理员 + liuziting + suzehong；渠道账号一律不可。
 * 用 username 白名单而非角色，是因为「谁能看成本」是业务授权不是系统角色，
 * 换人时改这里一行即可，不必动权限模型。
 */
function canSeeSensitive(req) {
  return canSeeCpsSensitive(req);
}

/**
 * 客户端永远不能自己设的字段。
 * created_at 必须在列：能设它就能倒填台账日期，审计链路直接失真。
 * 溯源字段（uploader/author/recorder）由服务端按当前登录人写死，
 * 否则任何有写权限的人都能把记录挂到别人名下。
 */
const PROTECTED_FIELDS = [
  'id', 'created_at', 'updated_at',
  'uploader_id', 'uploader_name', 'author_id', 'author_name', 'recorder_id', 'recorder_name',
];

function stripProtected(body) {
  const out = { ...body };
  for (const f of PROTECTED_FIELDS) delete out[f];
  return out;
}

/** 单行脱敏。create/update 的返回值必须走它 —— 只在 list 脱敏等于留了一扇后门：
 *  发一个空 body 的 PUT 循环 id，就能把成本列全捞出来。 */
function maskOne(row, table, allowed) {
  const json = row && typeof row.toJSON === 'function' ? row.toJSON() : row;
  return maskRows([json], table, allowed)[0];
}

function maskRows(rows, table, allowed) {
  if (allowed) return rows;
  const fields = SENSITIVE_FIELDS[table] || [];
  if (!fields.length) return rows;
  return rows.map((r) => {
    const o = { ...r };
    for (const f of fields) o[f] = null;
    o._masked = true;
    return o;
  });
}

function hasSensitiveInput(body, table) {
  const fields = SENSITIVE_FIELDS[table] || [];
  return fields.some((field) => Object.prototype.hasOwnProperty.call(body || {}, field));
}

/**
 * 研究台是内部分析台，渠道账号一律无权访问（读写皆然）。
 *
 * 为什么整体拒绝而不是逐表脱敏：这里存的是通道客诉红线、对冲处置策略、
 * 渠道评级与舆情、竞对情报、内部复盘、各家结算金额 —— 逐字段去猜"这条能不能给渠道看"
 * 迟早会漏。前端本来也不对渠道展示这个页签（CpsPage 里渠道走极简视图），
 * 接口层跟上即可，语义一致且不会失守。
 *
 * 另外这也修掉了一个失败敞开：原实现写的是
 *   if (dataScopeType === 'cps_channel' && dataScopeValue) return { channel_id: value };
 *   return {};
 * 渠道账号若未绑定 cps_channel_id（cps_channel_viewer 恰好不在
 * validateCpsUserPayload 的强制绑定校验范围内），dataScopeValue 为 null →
 * 落进 return {} → 无任何过滤 → 看到全部渠道。而全站单一事实源
 * utils/scopeWhere.js 对同样情形是抛错转 403。安全默认必须是拒绝，不是放行。
 */
function isChannelAccount(req) {
  const a = req.access || {};
  return a.cpsDataScopeType === 'cps_channel' || a.dataScopeType === 'cps_channel' || a.cpsCountOnly === true;
}

function denyChannel(req, res) {
  if (!isChannelAccount(req)) return false;
  error(res, '研究台为内部分析数据，渠道账号无权访问', 403, 403);
  return true;
}

function isWriteAllowed(req) {
  const a = req.access || {};
  if (a.cpsDataScopeType === 'cps_channel' || a.dataScopeType === 'cps_channel') return false;
  if (['admin', 'super_admin'].includes(a.role)) return true;
  // cps.admin 权限点由 cps_role=cps_admin 叠加而来，直接查权限列表比查角色名稳
  if (Array.isArray(a.permissions) && a.permissions.includes('cps.admin')) return true;
  return SENSITIVE_USERNAMES.includes(String(a.username || ''));
}

const operatorOf = (req) => ({ id: req.user?.id || req.access?.userId, name: req.user?.name || req.user?.username || req.access?.username || '' });

// ── 通用 CRUD 工厂 ────────────────────────────────────────────────
const REGISTRY = {
  // 只留三张：现有 cps_daily_metrics 放不下的东西。
  // 投放消耗/冲量/支付通道/流量场已改为直接加在 cps_daily_metrics 上（迁移 007），
  // 结算、渠道画像、续费 cohort 原本就能从现有日报算出来，不再单立表。
  complaints: { model: CpsComplaint, table: 'cps_complaints', order: [['stat_date', 'DESC'], ['id', 'DESC']] },
  'pay-channels': { model: CpsPayChannel, table: 'cps_pay_channels', order: [['id', 'ASC']] },
  intel: { model: CpsIntelFeed, table: 'cps_intel_feed', order: [['happened_at', 'DESC'], ['id', 'DESC']] },
  // 续费队列台账（2026-09-03 一期）：渠道对账单里的「第 N 期扣费成功数」录到这里，
  // 队列预测就能用真实曲线替掉几何 r^k 近似。日报表的续费行不带签约月，这件事只能靠它。
  // 日期列是 cohort_month（'YYYY-MM'），不是 DATE —— from/to 过滤在 list 里单独处理。
  cohorts: {
    model: CpsRenewalCohort,
    table: 'cps_renewal_cohorts',
    monthCol: 'cohort_month',
    order: [['cohort_month', 'DESC'], ['period_no', 'ASC'], ['id', 'DESC']],
  },
};

/**
 * 数值字段校验:min=0 只在前端 UI 生效,直连 API 可以塞负数(2026-08-22 对抗审计 H1)。
 * 负的 complaint_count 会压低 7 日滚动客诉率 → 红线判定失真 → 该买对冲单时不买。
 * 服务端必须自己把门。
 */
// 「今天」按业务日算，不用 UTC —— 服务器时区与录入人所在时区不一定同一天，
// 用 UTC 会在傍晚把当天的正常录入判成未来。
function todayStr() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const FIELD_RULES = {
  intel: {
    source_url: { url: true },
  },
  complaints: {
    // 客诉日期不许是未来：手滑把 2026 敲成 2027 的行会安静潜伏到明年才进
    // 滚动窗口，届时既算不进当期客诉率、又无从追溯。UI 也禁选，双保险。
    stat_date: { notFuture: true },
    complaint_count: { int: true, min: 0 },
    base_order_count: { int: true, min: 0 },
    handled_count: { int: true, min: 0 },
    official_rate_bp: { min: 0 },
  },
  'pay-channels': {
    complaint_redline_bp: { min: 0 },
    fee_rate: { min: 0, max: 1 },
    our_share_rate: { min: 0, max: 1 },
  },
  // 队列台账：负的 paid_count 会让存活率变负 → 预测直接崩；期数必须 ≥1（第 1 期 = 签约后首次扣费）。
  // cohort_month 走 'YYYY-MM' 正则 + 不许是未来月：录错年份的行会安静潜伏，届时无从追溯。
  cohorts: {
    cohort_month: { month: true, notFuture: true },
    period_no: { int: true, min: 1, max: 60 },
    due_count: { int: true, min: 0 },
    paid_count: { int: true, min: 0 },
    terminate_count: { int: true, min: 0 },
    refund_count: { int: true, min: 0 },
    paid_amount: { min: 0 },
    channel_id: { int: true, min: 1 },
    product_id: { int: true, min: 1 },
    pay_channel_id: { int: true, min: 1 },
  },
};

function validateFields(resourceKey, payload) {
  const rules = FIELD_RULES[resourceKey];
  if (!rules) return null;
  for (const [field, r] of Object.entries(rules)) {
    const v = payload[field];
    if (v === undefined || v === null || v === '') continue;
    // 链接列只收 http(s)（2026-09-11 审计）：javascript: 会被前端渲染成可点的 <a href>，等于存储型 XSS
    if (r.url) {
      if (!/^https?:\/\/\S+$/i.test(String(v).trim())) return `${field} 必须是 http(s) 链接`;
      continue;
    }
    // 月粒度列（cohort_month）：'YYYY-MM'，不许是未来月
    if (r.month) {
      const m = String(v).slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(m)) return `${field} 需为 YYYY-MM（填的是 ${v}）`;
      if (r.notFuture && m > todayStr().slice(0, 7)) return `${field} 不能是未来月份（填的是 ${m}）`;
      continue;
    }
    if (r.notFuture) {
      const d = String(v).slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return `${field} 日期格式不对`;
      if (d > todayStr()) return `${field} 不能是未来日期（填的是 ${d}）`;
      continue;
    }
    const n = Number(v);
    if (!Number.isFinite(n)) return `${field} 必须是数字`;
    if (r.int && !Number.isInteger(n)) return `${field} 必须是整数`;
    if (r.min !== undefined && n < r.min) return `${field} 不能小于 ${r.min}`;
    if (r.max !== undefined && n > r.max) return `${field} 不能大于 ${r.max}`;
  }
  return null;
}

function resolve(req, res) {
  // 用 hasOwnProperty 而非直接取值：REGISTRY 是对象字面量，会继承 Object.prototype，
  // 直接取 REGISTRY['constructor'] 拿到的是函数，绕过下面的 !spec 判空 → 后续崩成 500。
  const key = String(req.params.resource || '');
  if (!Object.prototype.hasOwnProperty.call(REGISTRY, key)) {
    error(res, '未知的研究台资源', 404, 404); return null;
  }
  return REGISTRY[key];
}

/** GET /api/cps/research/:resource */
async function list(req, res) {
  if (denyChannel(req, res)) return;
  try {
    const spec = resolve(req, res); if (!spec) return;
    const where = {};   // 渠道账号已在入口被拒，此处无需再按渠道收窄
    // 日期区间过滤（投流日表 / 情报流 / cohort 各有自己的日期列）
    const dateCol = spec.model === CpsComplaint ? 'stat_date'
      : spec.model === CpsIntelFeed ? 'happened_at' : null;
    if (dateCol && (req.query.from || req.query.to)) {
      where[dateCol] = {};
      if (req.query.from) where[dateCol][Op.gte] = req.query.from;
      if (req.query.to) where[dateCol][Op.lte] = req.query.to;
    }
    // 月粒度台账（cohorts）：cohort_month 是 'YYYY-MM' 字符串，把 from/to 截到前 7 位再比。
    // 直接拿 'YYYY-MM-DD' 去比字符串会把整个起始月漏掉（'2026-05' < '2026-05-01'）。
    if (spec.monthCol && (req.query.from || req.query.to)) {
      where[spec.monthCol] = {};
      if (req.query.from) where[spec.monthCol][Op.gte] = String(req.query.from).slice(0, 7);
      if (req.query.to) where[spec.monthCol][Op.lte] = String(req.query.to).slice(0, 7);
    }
    // 数值守卫（2026-09-02 审计 M-6）：`Number('abc')` 得 NaN，直接进 where 会让
    // Sequelize 生成 `channel_id = NaN`，SQLite 把裸 NaN 当标识符 →
    // `SQLITE_ERROR: no such column: NaN` → 整个研究台列表 500。
    // 传了但不是正整数一律 400 明确报错（静默忽略会让人以为筛选生效了）。
    if (req.query.channel_id !== undefined && req.query.channel_id !== '') {
      const channelId = toPositiveInt(req.query.channel_id);
      if (channelId === null) return error(res, 'channel_id 必须是正整数', 400, 400);
      if (!where.channel_id) where.channel_id = channelId;
    }

    // pageSize 同理：'abc' 走 `|| 200` 没事，但 -5 会原样进 limit（Math.min(-5,1000) = -5），
    // 负 limit 在 SQLite 上是「不限制」，在别的方言上直接报错。统一收进 [1, 1000]。
    const limit = clampPageSize(req.query.pageSize, 200, 1000);
    const rows = await spec.model.findAll({ where, order: spec.order, limit, raw: true });
    return success(res, maskRows(rows, spec.table, canSeeSensitive(req)));
  } catch (err) {
    console.error('研究台查询失败:', err);
    return error(res, '查询失败', 1, 500);
  }
}

/** POST /api/cps/research/:resource */
async function create(req, res) {
  if (denyChannel(req, res)) return;
  try {
    const spec = resolve(req, res); if (!spec) return;
    if (!isWriteAllowed(req)) return error(res, '无权维护研究台数据', 403, 403);
    if (!canSeeSensitive(req) && hasSensitiveInput(req.body, spec.table)) {
      return error(res, '无权写入成本敏感字段', 403, 403);
    }
    const payload = stripProtected(req.body);
    const vErr = validateFields(req.params.resource, payload);
    if (vErr) return error(res, vErr, 400, 400);
    const op = operatorOf(req);
    if (spec.model === CpsIntelFeed) { payload.author_id = op.id; payload.author_name = op.name; }
    if (spec.model === CpsComplaint) { payload.recorder_id = op.id; payload.recorder_name = op.name; }
    const row = await spec.model.create(payload);
    await logAudit(spec.table, row.id, 'create', op, null, row.toJSON());

    // 高影响情报录入即推：政策变化的价值全在时效上，等月报就晚了
    if (spec.model === CpsIntelFeed && payload.impact_level === 'high') {
      notifyHighImpactIntel(row.toJSON()).catch((e) => console.error('情报推送失败(已忽略):', e.message));
    }
    return success(res, maskOne(row, spec.table, canSeeSensitive(req)), '已保存');
  } catch (err) {
    // 不把 err.message 回给客户端：SequelizeDatabaseError 里带列名与约束片段
    console.error('研究台写入失败:', err);
    const hint = err?.name === 'SequelizeValidationError' ? '字段校验未通过' : '保存失败';
    return error(res, hint, 1, 500);
  }
}

/** PUT /api/cps/research/:resource/:id */
async function update(req, res) {
  if (denyChannel(req, res)) return;
  try {
    const spec = resolve(req, res); if (!spec) return;
    if (!isWriteAllowed(req)) return error(res, '无权维护研究台数据', 403, 403);
    if (!canSeeSensitive(req) && hasSensitiveInput(req.body, spec.table)) {
      return error(res, '无权写入成本敏感字段', 403, 403);
    }
    const row = await spec.model.findByPk(req.params.id);
    if (!row) return error(res, '记录不存在', 404, 404);
    const before = row.toJSON();
    // update 同样要剥保护字段：create 剥了而 update 没剥，等于留了后门
    const upErr = validateFields(req.params.resource, req.body || {});
    if (upErr) return error(res, upErr, 400, 400);
    await row.update(stripProtected(req.body));
    await logAudit(spec.table, row.id, 'update', operatorOf(req), before, row.toJSON());
    return success(res, maskOne(row, spec.table, canSeeSensitive(req)), '已更新');
  } catch (err) {
    console.error('研究台更新失败:', err);
    const hint = err?.name === 'SequelizeValidationError' ? '字段校验未通过' : '更新失败';
    return error(res, hint, 1, 500);
  }
}

/** DELETE /api/cps/research/:resource/:id */
async function remove(req, res) {
  if (denyChannel(req, res)) return;
  try {
    const spec = resolve(req, res); if (!spec) return;
    if (!isWriteAllowed(req)) return error(res, '无权维护研究台数据', 403, 403);
    const row = await spec.model.findByPk(req.params.id);
    if (!row) return error(res, '记录不存在', 404, 404);
    const before = row.toJSON();
    await row.destroy();
    await logAudit(spec.table, req.params.id, 'delete', operatorOf(req), before, null);
    return success(res, null, '已删除');
  } catch (err) {
    console.error('研究台删除失败:', err);
    return error(res, '删除失败', 1, 500);
  }
}

async function notifyHighImpactIntel(row) {
  const typeLabel = { pay_policy: '通道政策', provider_news: '渠道舆情', industry: '行业动态', postmortem: '事件复盘' }[row.intel_type] || row.intel_type;
  const lines = [
    `连包投流情报 · 高影响`,
    `[${typeLabel}] ${row.title}`,
    row.effective_date ? `生效日：${row.effective_date}` : '',
    row.content ? String(row.content).slice(0, 500) : '',
    row.author_name ? `录入：${row.author_name}` : '',
  ].filter(Boolean);
  const content = lines.join('\n');
  await pushTargetService.notifyTarget({
    type: 'cps_alert',
    channels: ['inapp', 'popo'],
    level: 'warning',
    title: '连包投流情报',
    body: content,
    link: '/cps?tab=research',
    popo: { content },
    collapseId: `cps_intel_${row.id}`,
    data: { summary_extra: true, intel_id: row.id },
  });
}

/**
 * GET /api/cps/research/meta
 * 前端下拉与口径展示要用的基础信息：渠道、产品、支付通道、流量场、默认留成比例。
 */
async function meta(req, res) {
  if (denyChannel(req, res)) return;
  try {
    const sensitiveAllowed = canSeeSensitive(req);
    const [channels, products, payChannels] = await Promise.all([
      CpsChannel.findAll({ attributes: ['id', 'name', 'status'], raw: true }),
      CpsProduct.findAll({ attributes: ['id', 'name'], raw: true }),
      CpsPayChannel.findAll({ attributes: ['id', 'name', 'channel_type', 'complaint_redline_bp', 'status'], raw: true }),
    ]);
    return success(res, {
      channels, products, pay_channels: payChannels,
      default_our_share: sensitiveAllowed ? DEFAULT_OUR_SHARE : null,
      can_see_sensitive: sensitiveAllowed,
      can_write: isWriteAllowed(req),
    });
  } catch (err) {
    console.error('研究台元数据失败:', err);
    return error(res, '加载失败', 1, 500);
  }
}

// notifyHighImpactIntel 供作战室「人工投喂」确认入库后复用同一条高影响推送（2026-11-06）
module.exports = { list, create, update, remove, meta, notifyHighImpactIntel, _internal: { canSeeSensitive, isWriteAllowed, hasSensitiveInput, DEFAULT_OUR_SHARE, SENSITIVE_FIELDS, validateFields, toPositiveInt, clampPageSize } };
