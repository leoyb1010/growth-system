const { Op } = require('sequelize');
const { sequelize, CpsChannel, CpsProduct, CpsDailyMetric, CpsDailyMetricSnapshot, CpsAlertEvent } = require('../models');
const { writeTx } = require('../utils/writeTx'); // 写事务统一 IMMEDIATE（M3）
const { success, error } = require('../utils/response');
const cpsCalc = require('../services/cpsCalcService');
const { resolveUnitPrice } = require('../utils/cpsPrice');
const cpsDashboardService = require('../services/cpsDashboardService');
const cpsForecastService = require('../services/cpsForecastService');
const cpsCohortForecastService = require('../services/cpsCohortForecastService');
const cpsImportService = require('../services/cpsImportService');
const cpsExportService = require('../services/cpsExportService');
const cpsAlertService = require('../services/cpsAlertService');
const { yesterdayString } = require('../utils/businessDate');
const { clientErrorMessage } = require('../utils/clientError');
const { logAudit } = require('../services/auditLogService');
const {
  canSeeCpsSensitive,
  mergeScopeWhere,
  assertPayloadInScope,
  applyScopeFilters,
  scopeFilters,
  maskMetricSensitive,
  maskSnapshotPayload,
} = require('../utils/cpsAccess');

function parseIds(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(Number).filter(Boolean);
  return String(value).split(',').map(Number).filter(Boolean);
}

/**
 * 列表 limit 守卫（2026-09-02 审计，低危）：非法/缺省回 fallback，超界收到 max。
 * 无上限的 limit 是最省事的内存放大器——一个 ?limit=999999 就能把整表拉进进程。
 */
function clampLimit(value, fallback, max) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), max);
}

function buildMetricWhere(query) {
  const where = {};
  if (query.start_date && query.end_date) {
    where.stat_date = { [Op.between]: [query.start_date, query.end_date] };
  } else if (query.stat_date) {
    where.stat_date = query.stat_date;
  }
  const channelIds = parseIds(query.channel_ids);
  const productIds = parseIds(query.product_ids);
  if (channelIds.length) where.channel_id = { [Op.in]: channelIds };
  if (productIds.length) where.product_id = { [Op.in]: productIds };
  if (query.source) where.source = query.source;
  if (query.status) where.status = query.status;
  return where;
}

function isCpsChannelScope(req) {
  return req.dataScope?.type === 'cps_channel';
}

// ============ 渠道只读观察者(cps_channel_viewer)的三层约束 ============
// 该角色用于给外部渠道开「只看指定产品签约量」的账号：渠道范围 → 产品白名单 → 金额脱敏。

// 超出「查询签约数」范围的能力(预测/导出/快照)对只读观察者一律拒绝
function isCountOnly(req) {
  return !!(req.dataScope?.countOnly || req.access?.cpsCountOnly);
}
function denyCountOnly(req, res) {
  if (!isCountOnly(req)) return false;
  error(res, '当前账号仅可查询授权产品的签约数据，无权使用该功能', 403, 403);
  return true;
}

// 3) 金额脱敏：只读观察者只能看订单数，递归剔除响应里所有金额/单价字段。
//    白名单式做不到(响应结构多层且各服务不一)，故用键名黑名单递归过滤，新增金额字段也会被自动挡住。
//    2026-09-04 S1：旧正则只挡 `_amount$` / `price$` 这类「以金额词结尾」的键，
//    cpsDashboardService 的 day_over_day / top_channels 带的 actual_amount_delta、
//    actual_amount_delta_pct、amount_delta、amount_delta_pct 全部漏网——
//    delta ÷ pct 就能精确反推出绝对收入，脱敏形同虚设。现在只要键名里出现
//    amount / price / revenue / income / gmv 任一金额词（不论前后缀、不论 _delta/_pct 派生）一律剔除。
const AMOUNT_KEY_RE = /(amount|price|revenue|income|gmv)/i;
function maskAmounts(data) {
  if (Array.isArray(data)) return data.map(maskAmounts);
  if (data && typeof data === 'object' && !(data instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(data)) {
      if (AMOUNT_KEY_RE.test(k)) continue;
      out[k] = maskAmounts(v);
    }
    return out;
  }
  return data;
}
function maybeMask(req, data) {
  return isCountOnly(req) ? maskAmounts(data) : data;
}

// 渠道侧账号（含只读观察者）不透出内部报警口径：threshold_value/rule_code 等
// 等于告诉渠道「退款率到多少我们才报警」（2026-08-29 审计 AC-N4/F-8）。
// 事件本身（指标名/实测值/级别/文案）照常给——那是它自己渠道的数据。
const ALERT_INTERNAL_KEYS = ['threshold_value', 'rule_code', 'rule_id', 'notify_emails'];
function isChannelSide(req) {
  const a = req?.access || {};
  return a.dataScopeType === 'cps_channel' || a.cpsDataScopeType === 'cps_channel' || isCountOnly(req);
}
const ALERT_AMOUNT_METRIC = /(amount|price|revenue|income|gmv)/i;
function stripAlertInternalForChannel(req, data) {
  if (!isChannelSide(req)) return data;
  const countOnly = isCountOnly(req);
  const strip = (row) => {
    if (!row || typeof row !== 'object') return row;
    const out = { ...row };
    for (const k of ALERT_INTERNAL_KEYS) delete out[k];
    // 只读观察者只看订单数：金额类指标（金额存在通用的 metric_value 字段里，按键名识别不出来）连实测值也不给
    const amountMetric = ALERT_AMOUNT_METRIC.test(String(out.metric || ''));
    if (countOnly && amountMetric) {
      delete out.metric_value;
      if (out.message !== undefined) out.message = '触发预警';
      if (out.title !== undefined) out.title = String(out.title).replace(/[\d][\d,.]*/g, '').trim() || 'CPS 预警';
      return out;
    }
    // message 正文由 cpsAlertService 拼成「metric=值, 阈值>=x」，阈值又从正文漏出去了
    // （r7 S-2 只改了推送出口）。渠道侧只留指标与实测值（2026-09-11 审计 M-3）。
    if (out.message !== undefined) {
      const v = Number(out.metric_value);
      out.message = out.metric ? `${out.metric}=${Number.isFinite(v) ? v.toFixed(4) : '-'}` : '触发预警';
    }
    return out;
  };
  return Array.isArray(data) ? data.map(strip) : strip(data);
}

function maskCpsResponse(req, data) {
  return maskMetricSensitive(maybeMask(req, data), canSeeCpsSensitive(req));
}

function todayString() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}

function parseUnitPrice(value, fallback) {
  const raw = value === undefined || value === null || value === '' ? fallback : value;
  const number = Number(raw || 0);
  if (!Number.isFinite(number) || number < 0) return null;
  return number;
}

function validateStatDate(value) {
  if (!value) return '缺少 stat_date';
  if (String(value) > todayString()) return 'stat_date 不能晚于今天';
  return null;
}

async function getDashboard(req, res) {
  try {
    const scopedQuery = { ...applyScopeFilters(req, req.query), __scoped: true };
    const data = await cpsDashboardService.getDashboard(scopedQuery);
    return success(res, maskCpsResponse(req, data));
  } catch (err) {
    console.error('CPS dashboard error:', err);
    // scopeError 是 cpsAccess 显式抛出的数据范围业务错误（中文用户文案），可回传；其余不回传内部细节
    return error(res, err.scopeError ? err.message : '获取CPS看板失败');
  }
}

/**
 * 日实收热力（只读）
 * GET /api/cps/daily-heat?days=63   或  ?month=YYYY-MM
 * ------------------------------------------------------------------
 * 主控台热力图取数：按日汇总 actual_amount / actual_count，走与看板同一套数据范围收窄
 * （渠道账号只看本渠道、产品白名单账号只看授权产品）。只读，纯新增。
 */
async function getDailyHeat(req, res) {
  try {
    const where = mergeScopeWhere(req);

    let start; let end;
    if (req.query.month && /^\d{4}-\d{2}$/.test(req.query.month)) {
      const [y, m] = req.query.month.split('-').map(Number);
      start = new Date(y, m - 1, 1); end = new Date(y, m, 0);
    } else {
      const days = Math.max(7, Math.min(120, parseInt(req.query.days, 10) || 63));
      end = new Date(); start = new Date(); start.setDate(end.getDate() - days + 1);
    }
    const f = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    where.stat_date = { [Op.between]: [f(start), f(end)] };

    const rows = await CpsDailyMetric.findAll({
      where,
      attributes: [
        'stat_date',
        [sequelize.fn('COALESCE', sequelize.fn('SUM', sequelize.col('actual_amount')), 0), 'amount'],
        [sequelize.fn('COALESCE', sequelize.fn('SUM', sequelize.col('actual_count')), 0), 'count'],
      ],
      group: ['stat_date'],
      order: [['stat_date', 'ASC']],
      raw: true,
    });
    const days = rows.map((r) => ({ date: r.stat_date, amount: Number(r.amount) || 0, count: Number(r.count) || 0 }));
    // 只读观察者：金额脱敏，只给笔数
    const masked = maybeMask(req, { days });
    return success(res, { start: f(start), end: f(end), days: masked.days || days });
  } catch (err) {
    console.error('CPS daily heat error:', err);
    return error(res, err.scopeError ? err.message : '获取日实收热力失败');
  }
}

async function getForecast(req, res) {
  try {
    if (denyCountOnly(req, res)) return; // 预测含收入口径，超出只读观察者授权范围
    // 维度 id：传了但一个正整数都解析不出来 → 400（2026-09-04 L1，与 /cps/forecast/cohort 同款，
    // 同用队列服务那个只收正整数的 parseIds：本文件的 parseIds 会把 -1 当合法 id 放进 where）。
    // 此前 ?channel_ids=abc 被静默清空、按全量返回：用户以为筛了渠道，看到的其实是全量。
    const rawQuery = req.query || {};
    for (const key of ['channel_ids', 'product_ids', 'target_product_ids']) {
      const raw = rawQuery[key];
      if (raw === undefined || raw === null || raw === '') continue;
      if (!cpsCohortForecastService._internal.parseIds(raw).length) {
        return error(res, `${key} 必须是正整数（可用逗号分隔）`, 400, 400);
      }
    }
    const q = applyScopeFilters(req, rawQuery);
    const scopedQuery = {
      channel_ids: q.channel_ids,
      product_ids: q.product_ids,
      as_of: q.as_of,
      scenario: {
        new_sign_factor: q.new_sign_factor,
        effective_from: q.effective_from,
        recover_after_days: q.recover_after_days,
        renewal_decay_monthly: q.renewal_decay_monthly,
        target_product_ids: q.target_product_ids,
      },
    };
    const data = await cpsForecastService.getForecast(scopedQuery);
    return success(res, maskCpsResponse(req, data));
  } catch (err) {
    console.error('CPS forecast error:', err);
    return error(res, err.scopeError ? err.message : '获取CPS预测失败');
  }
}

/**
 * GET /api/cps/forecast/cohort —— 月度队列预测（一期）
 *
 * 与 /cps/forecast（日流速模型）并列而不是合并：
 *  · 日模型回答「照现在这个流速跑，本季/全年收多少」；
 *  · 队列模型回答「这个月签的人，往后每个月还会付多少」——8 月新签塌方的滞后影响
 *    只有后者算得出来。两者口径不同，硬塞进同一个响应会让人以为是同一个数的两种写法。
 *  · 另一个现实理由：日模型那条路径被 forecastSnapshotService 每天调用，
 *    把队列查询挂上去等于给快照链路平白加一倍查询。
 *
 * 参数全部走守卫：id 只收正整数（NaN 进 where 在 SQLite 上是 500），日期只收 YYYY-MM-DD，
 * 覆盖值只收有限数字，越界一律 400 明说，不静默忽略（静默会让人以为人工口径生效了）。
 */
function pickOverrides(query) {
  const out = {};
  const errors = [];
  const numeric = {
    keep: [0, 1], arpu_new: [0, 10000], arpu_ren: [0, 10000],
    retention: [0.3, 0.99], after_sale_rate: [0, 1],
  };
  for (const [key, [lo, hi]] of Object.entries(numeric)) {
    const raw = query[key];
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(raw);
    if (!Number.isFinite(n)) { errors.push(`${key} 必须是数字`); continue; }
    if (n < lo || n > hi) { errors.push(`${key} 需在 ${lo}~${hi} 之间`); continue; }
    out[key] = n;
  }
  // new_sign_monthly=2026-10:50000,2026-11:60000
  if (query.new_sign_monthly) {
    const plan = {};
    for (const part of String(query.new_sign_monthly).split(',')) {
      const [m, v] = part.split(':');
      if (!/^\d{4}-\d{2}$/.test(String(m || '').trim())) { errors.push('new_sign_monthly 月份需为 YYYY-MM'); continue; }
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 1e9) { errors.push(`new_sign_monthly ${m} 的数值不合法`); continue; }
      plan[String(m).trim()] = n;
    }
    if (Object.keys(plan).length) out.new_sign_monthly = plan;
  }
  return { overrides: out, errors };
}

async function getCohortForecast(req, res) {
  try {
    if (denyCountOnly(req, res)) return;   // 队列预测含收入口径，超出只读观察者授权范围
    // 参数校验放在数据范围收窄之前：脏参数应当稳定得到 400，而不是先撞上别的异常
    const rawQuery = req.query || {};
    // 只查格式不够：2026-13-40 也能过正则，然后在 toISOString 处抛 RangeError，
    // 被兜底成一句「获取失败」——参数错要在门口说清楚（复审 debug 抓到）。
    if (rawQuery.as_of && (
      !/^\d{4}-\d{2}-\d{2}$/.test(String(rawQuery.as_of).slice(0, 10))
      || Number.isNaN(Date.parse(`${String(rawQuery.as_of).slice(0, 10)}T00:00:00Z`))
      || new Date(`${String(rawQuery.as_of).slice(0, 10)}T00:00:00Z`).toISOString().slice(0, 10) !== String(rawQuery.as_of).slice(0, 10)
    )) {
      return error(res, 'as_of 需为有效日期（YYYY-MM-DD）', 400, 400);
    }
    const { overrides, errors: ovErrors } = pickOverrides(rawQuery);
    if (ovErrors.length) return error(res, ovErrors[0], 400, 400);

    // 维度 id：传了但一个正整数都解析不出来 → 400。
    // 静默忽略比 500 更坏：用户以为筛了渠道，看到的其实是全量（研究台 2026-09-02 已按同一条修过）。
    for (const key of ['channel_ids', 'product_ids', 'pay_channel_ids']) {
      const raw = rawQuery[key];
      if (raw === undefined || raw === null || raw === '') continue;
      if (!cpsCohortForecastService._internal.parseIds(raw).length) {
        return error(res, `${key} 必须是正整数（可用逗号分隔）`, 400, 400);
      }
    }

    const horizonRaw = req.query.horizon_months;
    let horizon;
    if (horizonRaw !== undefined && horizonRaw !== '') {
      const n = Number(horizonRaw);
      if (!Number.isInteger(n) || n < 1 || n > 24) return error(res, 'horizon_months 需为 1~24 的整数', 400, 400);
      horizon = n;
    }

    const scenario = req.query.pause_from ? {
      pause_from: String(req.query.pause_from).slice(0, 7),
      pause_months: req.query.pause_months,
      pause_ratio: req.query.pause_ratio,
      resume_ratio: req.query.resume_ratio,
      resume_ramp_months: req.query.resume_ramp_months,
    } : null;
    if (scenario && !/^\d{4}-\d{2}$/.test(scenario.pause_from)) {
      return error(res, 'pause_from 需为 YYYY-MM', 400, 400);
    }

    // 数据范围收窄（渠道账号会被强制改写成自己的渠道）
    const q = applyScopeFilters(req, rawQuery);

    const data = await cpsCohortForecastService.getCohortForecast({
      channel_ids: q.channel_ids,
      product_ids: q.product_ids,
      pay_channel_ids: req.query.pay_channel_ids,
      as_of: q.as_of,
      horizon_months: horizon,
      overrides,
      scenario,
    });
    return success(res, maskCpsResponse(req, data));
  } catch (err) {
    if (err && err.badRequest) return error(res, clientErrorMessage(err, '参数不合法'), 400, 400);
    console.error('CPS cohort forecast error:', err);
    // 不回传 err.message 原文：Sequelize 的错误里带列名与约束片段
    return error(res, err.scopeError ? err.message : clientErrorMessage(err, '获取CPS队列预测失败'));
  }
}

async function getMetrics(req, res) {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const pageSize = Math.min(Math.max(Number(req.query.pageSize) || 20, 1), 200);
    const where = mergeScopeWhere(req, buildMetricWhere(req.query));

    const result = await CpsDailyMetric.findAndCountAll({
      where,
      include: [
        { model: CpsChannel, as: 'channel', attributes: ['id', 'name', 'code'] },
        { model: CpsProduct, as: 'product', attributes: ['id', 'name', 'code', 'unit_price'] },
      ],
      order: [['stat_date', 'DESC'], ['channel_id', 'ASC'], ['product_id', 'ASC']],
      limit: pageSize, offset: (page - 1) * pageSize,
    });

    const rows = result.rows.map(row => cpsCalc.attachRates(row.toJSON()));
    return success(res, maskCpsResponse(req, { rows, total: result.count, page, pageSize }));
  } catch (err) {
    console.error('CPS getMetrics error:', err);
    return error(res, err.scopeError ? err.message : '获取CPS明细失败');
  }
}


/**
 * 投流维度四列(迁移 007 加在日报表上):仅内部角色可写。
 * 渠道账号提交一律剥除 —— 冲量与消耗是我方成本底牌,对渠道不可见更不可写;
 * pay_channel_id 若放开给渠道自报,红线分母就会被上报方左右。
 * 之前这四列没有任何写入路径,前端"待补"永远补不上(2026-08-22 能力审计 P0-2)。
 */
function pickFlowDims(req, payload) {
  if (!canSeeCpsSensitive(req)) return {};
  const out = {};
  for (const k of ['pay_channel_id', 'traffic_source_id']) {
    if (payload[k] !== undefined) out[k] = payload[k] === null || payload[k] === '' ? null : Number(payload[k]);
  }
  for (const k of ['spend_amount', 'boost_order_count', 'boost_cost']) {
    if (payload[k] !== undefined) {
      const v = payload[k];
      if (v === null || v === '') { out[k] = null; continue; }
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) continue;   // 负数/非法静默丢弃,不阻塞主流程
      out[k] = n;
    }
  }
  return out;
}

// 冲突时只回传编辑表单需要的字段，沿用明细的可见性规则。
function duplicateMetric(req, res, row) {
  const fields = ['id', 'version', 'stat_date', 'channel_id', 'product_id', 'unit_price', 'actual_amount',
    'new_sign_count', 'new_terminate_count', 'new_refund_count', 'renewal_count',
    'renewal_refund_count', 'after_sale_refund_count', 'complaint_count', 'remark'];
  const existing = row && maskCpsResponse(req, Object.fromEntries(fields.map(key => [key, row[key]])));
  return res.status(409).json({
    code: 409, message: '该日期、渠道和产品已有日报，本次未覆盖原记录。', existing,
  });
}

async function upsertMetric(req, res) {
  const payload = { ...(req.body || {}) };
  const createOnly = payload.create_only === true;
  // 渠道账号强制改写channel_id，无法伪造
  if (isCpsChannelScope(req)) {
    payload.channel_id = req.dataScope.value;
  }
  if (!payload.stat_date) return error(res, '缺少 stat_date', 400, 400);
  if (!payload.channel_id) return error(res, '缺少 channel_id', 400, 400);
  if (!payload.product_id) return error(res, '缺少 product_id', 400, 400);
  try {
    assertPayloadInScope(req, payload);
  } catch (scopeErr) {
    return error(res, scopeErr.message, 403, 403);
  }
  const dateError = validateStatDate(payload.stat_date);
  if (dateError) return error(res, dateError, 400, 400);

  const product = await CpsProduct.findByPk(payload.product_id);
  if (!product) return error(res, '产品不存在', 404, 404);

  const input = cpsCalc.sanitizeInput(payload);
  // 渠道账号无定价权、也不能自报来源/状态（复审 R2）：来源固定 channel_entry，状态走默认
  const channelScope = isCpsChannelScope(req);
  if (channelScope) {
    payload.source = 'channel_entry';
    delete payload.status;
  }
  // 表单留空 / 填 0 都视为「没给」，按字典价；字典也是 0 才用表单价或名称推断（2026-09-04 热修）
  const givenPrice = parseUnitPrice(payload.unit_price, null);
  if (givenPrice === null) return error(res, 'unit_price 不能为负数或非法数字', 400, 400);
  const unitPrice = resolveUnitPrice({ dictPrice: product.unit_price, givenPrice, name: product.name, canOverride: !channelScope }).price;
  const derived = cpsCalc.buildDerivedFields({ ...input, unit_price: unitPrice });
  const flowDims = pickFlowDims(req, payload);

  // 前端可能直接传入实际订单数/有效签约数等值，优先使用传入值覆盖派生计算。
  // 渠道账号（cps_channel 范围）一律不认这 8 个直传字段（2026-09-04 M1）：
  // 单价/来源/状态在 v1.92.4 已收口，但金额与实际/有效数仍可由渠道直接写入——
  // 等于让渠道改写我方收入口径。渠道侧只能报计数列，金额按「计数 × 字典单价」派生。
  if (!channelScope) {
    if (payload.actual_count !== undefined && payload.actual_count !== null) { derived.actual_count = Number(payload.actual_count); }
    if (payload.actual_amount !== undefined && payload.actual_amount !== null) { derived.actual_amount = Number(payload.actual_amount); }
    if (payload.effective_count !== undefined && payload.effective_count !== null) { derived.effective_count = Number(payload.effective_count); }
    if (payload.effective_amount !== undefined && payload.effective_amount !== null) { derived.effective_amount = Number(payload.effective_amount); }
    if (payload.new_sign_amount !== undefined && payload.new_sign_amount !== null) { derived.new_sign_amount = Number(payload.new_sign_amount); }
    if (payload.new_refund_amount !== undefined && payload.new_refund_amount !== null) { derived.new_refund_amount = Number(payload.new_refund_amount); }
    if (payload.renewal_amount !== undefined && payload.renewal_amount !== null) { derived.renewal_amount = Number(payload.renewal_amount); }
    if (payload.renewal_refund_amount !== undefined && payload.renewal_refund_amount !== null) { derived.renewal_refund_amount = Number(payload.renewal_refund_amount); }
  }

  const where = { stat_date: payload.stat_date, channel_id: payload.channel_id, product_id: payload.product_id };
  let t;
  try { t = await writeTx(); } catch (err) { console.error('开启事务失败:', err.message); return error(res, '数据库繁忙，请稍后重试', 503, 503); }
  let row;
  try {
    row = await CpsDailyMetric.findOne({ where, transaction: t, paranoid: false });

    if (createOnly && row && !row.deleted_at) {
      await t.rollback();
      return duplicateMetric(req, res, row);
    }
    if (row) {
      if (row.deleted_at) {
        // 管理员已删除的错误数据：快照留痕 → 硬删除 → 新建（避免 restore 复活旧数据）
        await CpsDailyMetricSnapshot.create({
          metric_id: row.id, stat_date: row.stat_date, channel_id: row.channel_id,
          product_id: row.product_id, version: row.version,
          payload_json: JSON.stringify(row.toJSON()),
          changed_by: req.user?.id, changed_by_name: req.user?.name || req.user?.username,
          change_reason: 'hard_delete_before_reimport',
        }, { transaction: t });
        await row.destroy({ force: true, transaction: t });
        row = await CpsDailyMetric.create({ ...where, ...input, ...derived, ...flowDims, unit_price: unitPrice, source: payload.source || 'manual', status: payload.status || 'confirmed', uploader_id: req.user?.id, uploader_name: req.user?.name || req.user?.username, version: 1, remark: payload.remark }, { transaction: t });
      } else {
        // 正常数据：快照 → 更新
        await CpsDailyMetricSnapshot.create({
          metric_id: row.id, stat_date: row.stat_date, channel_id: row.channel_id,
          product_id: row.product_id, version: row.version,
          payload_json: JSON.stringify(row.toJSON()),
          changed_by: req.user?.id, changed_by_name: req.user?.name || req.user?.username,
          change_reason: payload.change_reason || 'manual_update',
        }, { transaction: t });
        await row.update({ ...input, ...derived, ...flowDims, unit_price: unitPrice, source: payload.source || 'manual', status: payload.status || 'confirmed', uploader_id: req.user?.id, uploader_name: req.user?.name || req.user?.username, version: row.version + 1, remark: payload.remark }, { transaction: t });
      }
    } else {
      row = await CpsDailyMetric.create({ ...where, ...input, ...derived, ...flowDims, unit_price: unitPrice, source: payload.source || 'manual', status: payload.status || 'confirmed', uploader_id: req.user?.id, uploader_name: req.user?.name || req.user?.username, version: 1, remark: payload.remark }, { transaction: t });
    }

    await t.commit();
    return success(res, maskCpsResponse(req, cpsCalc.attachRates(row.toJSON())));
  } catch (err) {
    if (!t.finished) await t.rollback();
    // 另一事务抢先插入后，必须先回滚失败的事务再读取胜出的有效行。
    if (createOnly && err.name === 'SequelizeUniqueConstraintError') {
      const existing = await CpsDailyMetric.findOne({ where }).catch(() => null);
      return duplicateMetric(req, res, existing);
    }
    console.error('CPS upsertMetric error:', err);
    return error(res, '保存CPS数据失败');
  }
}


/**
 * PATCH /cps/metrics/:id/flow-dims —— 只补投流维度四列,绝不触碰业务数字。
 * 为什么必须独立端点:updateMetric 是整行重算语义(sanitizeInput 缺省即 0),
 * 拿它做"只补四列"的部分更新,会把该行的签约/续费/金额全部清零 ——
 * 2026-08-22 验证时实测 effective_count 561 → 0,差点让补录变成数据粉碎机。
 */
async function updateFlowDims(req, res) {
  let t;
  try { t = await writeTx(); } catch (err) { console.error('开启事务失败:', err.message); return error(res, '数据库繁忙，请稍后重试', 503, 503); }
  try {
    if (!canSeeCpsSensitive(req)) {
      await t.rollback();
      return error(res, '投流维度仅授权负责人可补录', 403, 403);
    }
    const row = await CpsDailyMetric.findOne({
      where: mergeScopeWhere(req, { id: Number(req.params.id) }),
      transaction: t,
    });
    if (!row) {
      await t.rollback();
      return error(res, '记录不存在或无权访问', 404, 404);
    }
    const dims = pickFlowDims(req, req.body || {});
    if (!Object.keys(dims).length) {
      await t.rollback();
      return error(res, '没有可更新的投流维度字段', 400, 400);
    }
    const before = row.toJSON();
    await CpsDailyMetricSnapshot.create({
      metric_id: row.id, stat_date: row.stat_date, channel_id: row.channel_id,
      product_id: row.product_id, payload_json: JSON.stringify(before),
      version: row.version, change_reason: req.body?.change_reason || 'flow_dims_enrich',
      changed_by: req.user?.id, changed_by_name: req.user?.name || req.user?.username,
    }, { transaction: t });
    await row.update({ ...dims, version: row.version + 1 }, { transaction: t });
    await t.commit();
    return success(res, { id: row.id, ...dims, version: row.version }, '投流维度已补录');
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error('补录投流维度失败:', err);
    return error(res, '补录失败', 1, 500);
  }
}

/**
 * PUT /cps/metrics/:id —— 整行重算式更新。
 *
 * 2026-09-02 审计 M-7：这里原本 ① 快照 create 与 row.update 各走各的连接（不在事务里），
 * ② version 只在 JS 里 +1、UPDATE 的 where 只有主键。两个人同时改同一行时：
 *   A 读到 version=3 → B 读到 version=3 → A 写入 version=4 → B 也写入 version=4，
 * B 的整行覆盖把 A 的修改静默抹掉，且库里留下两条 version=3 的快照（孤儿）。
 * 现在与 upsertMetric（:289 起）对齐：整段包进一个事务，UPDATE 的 where 带上读到的
 * version 做乐观锁，命中 0 行即说明期间有人改过 → 回滚 + 409（契约同 kpiController）。
 */
async function updateMetric(req, res) {
  let t;
  try { t = await writeTx(); } catch (err) { console.error('开启事务失败:', err.message); return error(res, '数据库繁忙，请稍后重试', 503, 503); }
  try {
    const row = await CpsDailyMetric.findOne({
      where: mergeScopeWhere(req, { id: Number(req.params.id) }),
      transaction: t,
    });
    if (!row) {
      await t.rollback();
      return error(res, '数据不存在或无权访问', 404, 404);
    }

    const payload = req.body || {};
    const baseVersion = Number(payload.version);
    if (!Number.isInteger(baseVersion) || baseVersion < 1) {
      await t.rollback();
      return error(res, '缺少有效 version，请重新打开编辑表单', 400, 400);
    }
    if (baseVersion !== row.version) {
      await t.rollback();
      return error(res, '这条 CPS 日报已被他人修改，请刷新后重新打开表单', 409, 409);
    }
    for (const key of ['stat_date', 'channel_id', 'product_id']) {
      if (payload[key] !== undefined && String(payload[key]) !== String(row[key])) {
        await t.rollback();
        return error(res, '编辑不支持变更日期、渠道或产品，请核对原始记录', 400, 400);
      }
    }
    const input = cpsCalc.sanitizeInput({ ...row.toJSON(), ...payload });
    const unitPrice = parseUnitPrice(payload.unit_price, row.unit_price);
    if (unitPrice === null) {
      await t.rollback();
      return error(res, 'unit_price 不能为负数或非法数字', 400, 400);
    }
    const inputsChanged = Number(row.unit_price) !== unitPrice
      || ['new_sign_count', 'new_refund_count', 'renewal_count', 'renewal_refund_count', 'after_sale_refund_count'].some((key) => Number(row[key]) !== input[key]);
    // 只修改说明时保留原始对账数字；数量或单价变化才重算。
    const derived = inputsChanged ? cpsCalc.buildDerivedFields({ ...input, unit_price: unitPrice }) : {};
    const flowDims = pickFlowDims(req, payload);

    await CpsDailyMetricSnapshot.create({
      metric_id: row.id, stat_date: row.stat_date, channel_id: row.channel_id,
      product_id: row.product_id, version: baseVersion,
      payload_json: JSON.stringify(row.toJSON()),
      changed_by: req.user?.id, changed_by_name: req.user?.name || req.user?.username,
      change_reason: payload.change_reason || 'manual_update',
    }, { transaction: t });

    // 乐观锁：where 必须带 version，否则并发写就是「后写的赢，先写的无声消失」
    const [affected] = await CpsDailyMetric.update(
      {
        ...input, ...derived, ...flowDims, unit_price: unitPrice,
        version: baseVersion + 1, remark: payload.remark,
        uploader_id: req.user?.id, uploader_name: req.user?.name || req.user?.username,
      },
      { where: { id: row.id, version: baseVersion }, transaction: t, individualHooks: false },
    );
    if (affected === 0) {
      // 回滚会把上面那条快照一并撤掉，不留孤儿
      await t.rollback();
      return error(res, '这条 CPS 日报已被他人修改，请刷新页面后重试', 409, 409);
    }

    await row.reload({ transaction: t });
    await t.commit();
    return success(res, maskCpsResponse(req, cpsCalc.attachRates(row.toJSON())));
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error('CPS updateMetric error:', err);
    return error(res, err.scopeError ? err.message : '更新CPS数据失败');
  }
}

/**
 * DELETE /cps/metrics/:id —— 软删（paranoid）。
 * 2026-09-04 L2：删除此前不落快照、不记审计，谁删了哪一行没有任何痕迹；
 * 现在与 upsert/update 同款：删除前先把整行快照进 cps_snapshots（change_reason=delete，带操作人），
 * 软删提交后再写 audit_logs（logAudit 走独立连接，须在事务提交之后）。
 */
async function deleteMetric(req, res) {
  let t;
  try { t = await writeTx(); } catch (err) { console.error('开启事务失败:', err.message); return error(res, '数据库繁忙，请稍后重试', 503, 503); }
  let before = null;
  try {
    const row = await CpsDailyMetric.findOne({
      where: mergeScopeWhere(req, { id: Number(req.params.id) }),
      transaction: t,
    });
    if (!row) {
      await t.rollback();
      return error(res, '数据不存在或无权访问', 404, 404);
    }
    before = row.toJSON();
    await CpsDailyMetricSnapshot.create({
      metric_id: row.id, stat_date: row.stat_date, channel_id: row.channel_id,
      product_id: row.product_id, version: row.version,
      payload_json: JSON.stringify(before),
      changed_by: req.user?.id, changed_by_name: req.user?.name || req.user?.username,
      change_reason: req.body?.change_reason || 'delete',
    }, { transaction: t });
    await row.destroy({ transaction: t });
    await t.commit();
  } catch (err) {
    if (!t.finished) await t.rollback();
    console.error('CPS deleteMetric error:', err);
    return error(res, err.scopeError ? err.message : '删除CPS数据失败');
  }
  await logAudit('cps_daily_metrics', before.id, 'delete',
    { id: req.user?.id, name: req.user?.name || req.user?.username }, before, null);
  return success(res, true);
}

async function getMetricSnapshots(req, res) {
  try {
    if (denyCountOnly(req, res)) return; // 快照含金额历史，只读观察者不开放

    // 安全修复：此前直接按 :id 返回快照，未校验该明细是否属于当前账号的数据范围，
    // 渠道账号只要猜 id 即可读到其他渠道的快照。改为先取宿主明细并校验范围。
    const metric = await CpsDailyMetric.findOne({
      where: mergeScopeWhere(req, { id: Number(req.params.id) }),
    });
    if (!metric) return error(res, '数据不存在或无权访问', 404, 404);

    const rows = await CpsDailyMetricSnapshot.findAll({ where: { metric_id: req.params.id }, order: [['created_at', 'DESC']] });
    return success(res, rows.map((row) => maskSnapshotPayload(row, canSeeCpsSensitive(req))));
  } catch (err) {
    console.error('CPS getMetricSnapshots error:', err);
    return error(res, err.scopeError ? err.message : '获取快照失败');
  }
}

async function importMetrics(req, res) {
  try {
    if (!req.file) return error(res, '请上传Excel文件', 400, 400);
    // 安全：渠道范围用户的渠道锁与来源标记必须由服务端在 multer 解析之后强制。
    // 早期实现把 forced_channel_id 写在 multer 之前的中间件里，会被 multipart body 重建抹掉，
    // 且 controller 里 `req.body.forced_channel_id ||` 让客户端表单字段优先 → 渠道用户可越权写任意渠道。
    // 这里对 cps_channel 范围一律用其自身渠道，忽略客户端传入字段。
    const channelScoped = isCpsChannelScope(req);
    const ownChannelId = channelScoped ? Number(req.dataScope?.value || req.user?.cps_channel_id) : null;
    if (channelScoped && !ownChannelId) return error(res, '当前账号未绑定CPS渠道', 403, 403);
    try {
      const filters = scopeFilters(req);
      const allowedProductIds = filters.product_ids
        ? filters.product_ids.split(',').map(Number).filter(Number.isFinite)
        : null;
      const result = await cpsImportService.importFromExcel(req.file.path, {
        stat_date: req.body.stat_date,
        uploader_id: req.user?.id,
        uploader_name: req.user?.name || req.user?.username,
        auto_create_dim: req.body.auto_create_dim !== 'false',
        // 「能不能自动建字典 / 能不能用 Excel 的单价列覆盖产品定价」必须按权限判，
        // 不能按 source 推断（2026-09-02 第七轮审计 M-10）。service 侧的兜底是
        // 「source !== channel_excel_import 即当作管理员」，那会把 cps_ops
        // （有 cps.write、无 cps.admin，数据范围又是全量）算进管理员分支。
        // 这里显式补传权限判定结果，让 service 用它而不是用兜底。
        can_admin_dim: !!req.access?.permissions?.includes('cps.admin'),
        can_create_products: channelScoped && !!req.access?.permissions?.includes('cps.import_create_product'),
        forced_channel_id: channelScoped ? ownChannelId : (req.body.forced_channel_id || null),
        default_product_id: req.body.default_product_id || null,
        allowed_product_ids: allowedProductIds,
        source: channelScoped ? 'channel_excel_import' : (req.body.source || 'admin_excel_import'),
      });
      return success(res, result);
    } finally {
      // 清理临时上传文件
      const fs = require('fs');
      fs.unlink(req.file.path, () => {});
    }
  } catch (err) { console.error('CPS import error:', err); return error(res, (err.scopeError || err.userFacing) ? err.message : '导入失败'); }
}

async function exportMetrics(req, res) {
  try {
    if (denyCountOnly(req, res)) return; // 导出含全字段(金额)，只读观察者不开放
    const buffer = await cpsExportService.exportToExcel(req.query, req.dataScope);
    res.setHeader('Content-Disposition', `attachment; filename="cps_metrics_${Date.now()}.xlsx"`);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return res.send(buffer);
  } catch (err) { console.error('CPS export error:', err); return error(res, err.scopeError ? err.message : '导出失败'); }
}

async function getAlerts(req, res) {
  try {
    const where = {};
    if (req.query.status) where.status = req.query.status;
    if (req.query.level) where.level = req.query.level;
    if (req.query.start_date && req.query.end_date) where.stat_date = { [Op.between]: [req.query.start_date, req.query.end_date] };
    const channelIds = parseIds(req.query.channel_ids), productIds = parseIds(req.query.product_ids);
    if (channelIds.length) where.channel_id = { [Op.in]: channelIds };
    if (productIds.length) where.product_id = { [Op.in]: productIds };
    const scopedWhere = mergeScopeWhere(req, where);

    const rows = await CpsAlertEvent.findAll({
      where: scopedWhere, include: [
        { model: CpsChannel, as: 'channel', attributes: ['id', 'name'] },
        { model: CpsProduct, as: 'product', attributes: ['id', 'name'] },
      ],
      // limit 必须封顶（2026-09-02 审计，低危）：原本 `Number(req.query.limit) || 100` 无上限，
      // ?limit=999999 会把整张预警表连 include 一起拉进内存再逐行脱敏。
      // 上限 1000 与研究台列表（cpsResearchController.clampPageSize）取同一档，别再各设各的。
      order: [['created_at', 'DESC']], limit: clampLimit(req.query.limit, 100, 1000),
    });
    return success(res, stripAlertInternalForChannel(req, maybeMask(req, rows.map(r => r.toJSON()))));
  } catch (err) {
    console.error('CPS getAlerts error:', err);
    return error(res, '获取预警失败');
  }
}

async function ackAlert(req, res) {
  try {
    const row = await CpsAlertEvent.findOne({
      where: mergeScopeWhere(req, { id: Number(req.params.id) }),
    });
    if (!row) return error(res, '预警不存在或无权访问', 404, 404);
    await row.update({ status: 'ack', ack_by: req.user?.id, ack_by_name: req.user?.name || req.user?.username, ack_at: new Date() });
    // 返回值走统一脱敏管线（此前裸 row 直出，与 list 侧口径不一致，F-8）
    return success(res, stripAlertInternalForChannel(req, maskCpsResponse(req, row.toJSON())));
  } catch (err) { return error(res, '确认预警失败'); }
}

// 手动触发预警检查（不用等 cron，立即检查昨天的数据）
async function checkAlertsNow(req, res) {
  try {
    const date = req.query.date || yesterdayString();
    const events = await cpsAlertService.checkAlertsForDate(date);
    return success(res, { date, events_count: events.length });
  } catch (err) {
    console.error('CPS checkAlertsNow error:', err);
    return error(res, '执行预警检查失败');
  }
}

module.exports = {
  getDashboard, getDailyHeat, getForecast, getCohortForecast, getMetrics, upsertMetric, updateMetric, deleteMetric,
  getMetricSnapshots, importMetrics, exportMetrics, getAlerts, ackAlert, checkAlertsNow, updateFlowDims,
  // 仅供单测锁死脱敏与范围不变量
  __private: { maskAmounts, AMOUNT_KEY_RE, stripAlertInternalForChannel },
};
