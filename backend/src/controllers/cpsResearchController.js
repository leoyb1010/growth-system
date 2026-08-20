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
  CpsPayChannel, CpsTrafficSource, CpsProviderProfile, CpsFlowDaily,
  CpsSettlement, CpsIntelFeed, CpsRenewalCohort, CpsComplaint, CpsChannel, CpsProduct, User,
} = require('../models');
const { success, error } = require('../utils/response');
const { logAudit } = require('../services/auditLogService');
const popoService = require('../services/popoService');

// 我方留成默认比例。通道档案里 our_share_rate 为空时取此值。
const DEFAULT_OUR_SHARE = 0.30;

/** 敏感字段：非授权用户读取时抹成 null，而不是整行不给 —— 结构一致前端才好渲染。 */
const SENSITIVE_FIELDS = {
  cps_flow_daily: ['spend_amount', 'boost_order_count', 'boost_cost'],
  cps_pay_channels: ['our_share_rate', 'fee_rate'],
  cps_provider_profiles: ['cpa_low', 'cpa_high'],
};

/**
 * 能否看敏感列。按用户当面确认的名单：管理员 + liuziting + suzehong；渠道账号一律不可。
 * 用 username 白名单而非角色，是因为「谁能看成本」是业务授权不是系统角色，
 * 换人时改这里一行即可，不必动权限模型。
 */
const SENSITIVE_USERNAMES = (process.env.CPS_RESEARCH_SENSITIVE_USERS || 'liuziting,suzehong')
  .split(',').map((s) => s.trim()).filter(Boolean);

function canSeeSensitive(req) {
  const a = req.access || {};
  if (a.dataScopeType === 'cps_channel') return false;       // 渠道账号：永远不可
  if (a.cpsCountOnly) return false;                          // 只读观察者同样不可
  if (['admin', 'super_admin'].includes(a.role)) return true;
  return SENSITIVE_USERNAMES.includes(String(a.username || ''));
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
  return a.dataScopeType === 'cps_channel' || a.cpsCountOnly === true;
}

function denyChannel(req, res) {
  if (!isChannelAccount(req)) return false;
  error(res, '研究台为内部分析数据，渠道账号无权访问', 403, 403);
  return true;
}

function isWriteAllowed(req) {
  const a = req.access || {};
  if (a.dataScopeType === 'cps_channel') return false;
  if (['admin', 'super_admin'].includes(a.role)) return true;
  // cps.admin 权限点由 cps_role=cps_admin 叠加而来，直接查权限列表比查角色名稳
  if (Array.isArray(a.permissions) && a.permissions.includes('cps.admin')) return true;
  return SENSITIVE_USERNAMES.includes(String(a.username || ''));
}

const operatorOf = (req) => ({ id: req.user?.id || req.access?.userId, name: req.user?.name || req.user?.username || req.access?.username || '' });

// ── 通用 CRUD 工厂 ────────────────────────────────────────────────
const REGISTRY = {
  'pay-channels': { model: CpsPayChannel, table: 'cps_pay_channels', order: [['name', 'ASC']] },
  'traffic-sources': { model: CpsTrafficSource, table: 'cps_traffic_sources', order: [['name', 'ASC']] },
  'provider-profiles': { model: CpsProviderProfile, table: 'cps_provider_profiles', order: [['channel_id', 'ASC']], scoped: true },
  'flow-daily': { model: CpsFlowDaily, table: 'cps_flow_daily', order: [['stat_date', 'DESC'], ['id', 'DESC']], scoped: true },
  settlements: { model: CpsSettlement, table: 'cps_settlements', order: [['period_start', 'DESC']], scoped: true },
  intel: { model: CpsIntelFeed, table: 'cps_intel_feed', order: [['happened_at', 'DESC'], ['id', 'DESC']] },
  complaints: { model: CpsComplaint, table: 'cps_complaints', order: [['stat_date', 'DESC'], ['id', 'DESC']], scoped: true },
  cohorts: { model: CpsRenewalCohort, table: 'cps_renewal_cohorts', order: [['cohort_month', 'DESC'], ['period_no', 'ASC']], scoped: true },
};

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
    const dateCol = (spec.model === CpsFlowDaily || spec.model === CpsComplaint) ? 'stat_date'
      : spec.model === CpsIntelFeed ? 'happened_at'
        : spec.model === CpsSettlement ? 'period_start' : null;
    if (dateCol && (req.query.from || req.query.to)) {
      where[dateCol] = {};
      if (req.query.from) where[dateCol][Op.gte] = req.query.from;
      if (req.query.to) where[dateCol][Op.lte] = req.query.to;
    }
    if (spec.model === CpsRenewalCohort && req.query.cohort_month) where.cohort_month = req.query.cohort_month;
    if (req.query.channel_id && !where.channel_id) where.channel_id = Number(req.query.channel_id);

    const limit = Math.min(Number(req.query.pageSize) || 200, 1000);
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
    const payload = stripProtected(req.body);
    const op = operatorOf(req);
    if (spec.model === CpsFlowDaily) { payload.uploader_id = op.id; payload.uploader_name = op.name; }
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
    const row = await spec.model.findByPk(req.params.id);
    if (!row) return error(res, '记录不存在', 404, 404);
    const before = row.toJSON();
    // update 同样要剥保护字段：create 剥了而 update 没剥，等于留了后门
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
  const receiver = process.env.CPS_SENTINEL_RECEIVER || process.env.POPO_ADMIN_RECEIVER || '';
  if (!receiver) return;
  const typeLabel = { pay_policy: '通道政策', provider_news: '渠道舆情', industry: '行业动态', postmortem: '事件复盘' }[row.intel_type] || row.intel_type;
  const lines = [
    `连包投流情报 · 高影响`,
    `[${typeLabel}] ${row.title}`,
    row.effective_date ? `生效日：${row.effective_date}` : '',
    row.content ? String(row.content).slice(0, 500) : '',
    row.author_name ? `录入：${row.author_name}` : '',
  ].filter(Boolean);
  await popoService.sendTextSafe({ receiver, content: lines.join('\n') });
}

/**
 * GET /api/cps/research/meta
 * 前端下拉与口径展示要用的基础信息：渠道、产品、支付通道、流量场、默认留成比例。
 */
async function meta(req, res) {
  if (denyChannel(req, res)) return;
  try {
    const [channels, products, payChannels, sources] = await Promise.all([
      CpsChannel.findAll({ attributes: ['id', 'name', 'status'], raw: true }),
      CpsProduct.findAll({ attributes: ['id', 'name'], raw: true }),
      CpsPayChannel.findAll({ attributes: ['id', 'name', 'channel_type', 'complaint_redline_bp', 'status'], raw: true }),
      CpsTrafficSource.findAll({ attributes: ['id', 'name', 'pricing_mode', 'status'], raw: true }),
    ]);
    return success(res, {
      channels, products, pay_channels: payChannels, traffic_sources: sources,
      default_our_share: DEFAULT_OUR_SHARE,
      can_see_sensitive: canSeeSensitive(req),
      can_write: isWriteAllowed(req),
    });
  } catch (err) {
    console.error('研究台元数据失败:', err);
    return error(res, '加载失败', 1, 500);
  }
}

module.exports = { list, create, update, remove, meta, _internal: { canSeeSensitive, isWriteAllowed, DEFAULT_OUR_SHARE, SENSITIVE_FIELDS } };
