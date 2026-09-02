/**
 * 研究台派生视图：把现有 CPS 日报数据直接喂进研究台，只把真正缺的维度留给手工补。
 * ------------------------------------------------------------------
 * 为什么需要这一层：
 *   投流研究刚上线时八本台账全是空表，而 cps_daily_metrics 里明明躺着 2000+ 行真实数据。
 *   原设计让人把日期/渠道/产品/订单/GMV 再录一遍 —— 同一份数据录两遍，既是白工又必然对不上。
 *   现有日报里**没有**的只有四样：支付通道、投放消耗、冲量单数、冲量成本 ——
 *   这四样已作为可空列直接加在 cps_daily_metrics 上（迁移 007），不再另立表。
 *   真正需要独立存放的只剩三样：客诉（红线按支付通道算，日报无此维度）、
 *   支付通道字典、情报流（不是经营数据）。
 *
 * 口径（取自现有日报，勿自行改动）：
 *   订单数 = effective_count（有效数：新签+续费 扣掉退款解约后的口径）
 *   GMV    = effective_amount
 *   实际到账 = actual_count / actual_amount
 * 全部只读。
 */
const { Op } = require('sequelize');
const { CpsDailyMetric, CpsChannel, CpsProduct, CpsPayChannel, CpsComplaint } = require('../models');

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const r2 = (v) => Number(num(v).toFixed(2));

/**
 * where 用的正整数守卫（2026-09-02 审计 M-6）。
 * 这里原本是 `if (channelId) where.channel_id = Number(channelId)` ——
 * 'abc' 是真值，Number('abc') 是 NaN，NaN 进 where 后 SQLite 报
 * `no such column: NaN`，整个派生视图 500。控制器侧已经做了 400 拦截，
 * 服务侧再兜一层：拿不到正整数就当「没传这个筛选」，绝不把 NaN 递给 Sequelize。
 */
function positiveIntOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * 投流日表的合并视图：现有日报的真实数字 + 手工补录的投流维度。
 * 一条日报行即便还没人补投流维度，也照样出现在列表里（补录列显示为空），
 * 这样用户看到的是"待补充"，而不是"什么都没有"。
 */
async function getFlowDailyMerged({ from, to, channelId = null, limit = 500 }) {
  const where = { stat_date: { [Op.between]: [from, to] } };
  const safeChannelId = positiveIntOrNull(channelId);
  if (safeChannelId !== null) where.channel_id = safeChannelId;

  const [daily, channels, products, payChannels] = await Promise.all([
    CpsDailyMetric.findAll({
      where,
      attributes: [
        'id', 'stat_date', 'channel_id', 'product_id',
        'new_sign_count', 'renewal_count', 'effective_count', 'effective_amount',
        'actual_count', 'actual_amount', 'unit_price',
        // ↓ 迁移 007 加在同一张表上的投流维度，不再另立新表
        'spend_amount', 'boost_order_count', 'boost_cost', 'pay_channel_id', 'traffic_source_id',
      ],
      raw: true,
    }),
    CpsChannel.findAll({ attributes: ['id', 'name'], raw: true }),
    CpsProduct.findAll({ attributes: ['id', 'name'], raw: true }),
    CpsPayChannel.findAll({ attributes: ['id', 'name'], raw: true }),
  ]);

  const chName = new Map(channels.map((c) => [c.id, c.name]));
  const prName = new Map(products.map((p) => [p.id, p.name]));
  const pcName = new Map(payChannels.map((p) => [p.id, p.name]));

  const rows = daily.map((d) => ({
    id: d.id,
    stat_date: d.stat_date,
    channel_id: d.channel_id,
    channel_name: chName.get(d.channel_id) || `#${d.channel_id}`,
    product_id: d.product_id,
    product_name: prName.get(d.product_id) || `#${d.product_id}`,
    // ↓ 现有日报本来就有的，只读
    new_sign: num(d.new_sign_count),
    renewal: num(d.renewal_count),
    order_count: num(d.effective_count),
    gmv_amount: r2(d.effective_amount),
    actual_amount: r2(d.actual_amount),
    unit_price: d.unit_price == null ? null : r2(d.unit_price),
    // ↓ 需要补的四样，没补就是 null
    pay_channel_id: d.pay_channel_id,
    pay_channel_name: d.pay_channel_id ? (pcName.get(d.pay_channel_id) || `#${d.pay_channel_id}`) : null,
    spend_amount: d.spend_amount == null ? null : r2(d.spend_amount),
    boost_order_count: d.boost_order_count,
    boost_cost: d.boost_cost == null ? null : r2(d.boost_cost),
    enriched: d.pay_channel_id != null || d.spend_amount != null
      || d.boost_order_count != null || d.boost_cost != null,
  }));
  rows.sort((a, b) => (a.stat_date < b.stat_date ? 1 : a.stat_date > b.stat_date ? -1
    : String(a.channel_name).localeCompare(String(b.channel_name))));

  const enrichedCount = rows.filter((r) => r.enriched).length;
  return {
    rows: rows.slice(0, limit),
    total: rows.length,
    enriched: enrichedCount,
    coverage_pct: rows.length ? Number(((enrichedCount / rows.length) * 100).toFixed(1)) : 0,
    note: '这里就是现有 CPS 日报本身：订单数与 GMV 直接取自它（有效口径），'
      + '支付通道 / 投放消耗 / 冲量为同一张表上新增的可空列，按需补录即可，不需要重复录数据。',
  };
}

/**
 * 渠道服务商记分卡：完全由现有日报算出，不需要任何手工录入。
 * 完全不需要额外的画像表 —— 渠道字典已有，指标全从日报算。
 */
async function getProviderScorecard({ from, to }) {
  const [daily, channels, complaints] = await Promise.all([
    CpsDailyMetric.findAll({
      where: { stat_date: { [Op.between]: [from, to] } },
      attributes: [
        'stat_date', 'channel_id',
        'new_sign_count', 'renewal_count', 'new_refund_count', 'renewal_refund_count',
        'after_sale_refund_count', 'new_terminate_count',
        'effective_amount', 'actual_amount',
      ],
      raw: true,
    }),
    CpsChannel.findAll({ attributes: ['id', 'name', 'status'], raw: true }),
    CpsComplaint.findAll({
      where: { stat_date: { [Op.between]: [from, to] } },
      attributes: ['channel_id', 'complaint_count'],
      raw: true,
    }),
  ]);

  const byCh = new Map();
  const days = new Map();
  for (const d of daily) {
    let a = byCh.get(d.channel_id);
    if (!a) {
      a = { new_sign: 0, renewal: 0, refund: 0, terminate: 0, gmv: 0, actual: 0 };
      byCh.set(d.channel_id, a);
      days.set(d.channel_id, new Set());
    }
    a.new_sign += num(d.new_sign_count);
    a.renewal += num(d.renewal_count);
    a.refund += num(d.new_refund_count) + num(d.renewal_refund_count) + num(d.after_sale_refund_count);
    a.terminate += num(d.new_terminate_count);
    a.gmv += num(d.effective_amount);
    a.actual += num(d.actual_amount);
    days.get(d.channel_id).add(d.stat_date);
  }
  const complaintByCh = new Map();
  for (const c of complaints) {
    if (!c.channel_id) continue;
    complaintByCh.set(c.channel_id, (complaintByCh.get(c.channel_id) || 0) + num(c.complaint_count));
  }

  const spanDays = Math.max(1, Math.round(
    (new Date(`${to}T00:00:00Z`) - new Date(`${from}T00:00:00Z`)) / 86400000
  ) + 1);

  const out = [];
  for (const c of channels) {
    const a = byCh.get(c.id);
    if (!a) {
      out.push({ channel_id: c.id, channel: c.name, status: c.status, has_data: false });
      continue;
    }
    const totalOrders = a.new_sign + a.renewal;
    const reported = days.get(c.id).size;
    out.push({
      channel_id: c.id,
      channel: c.name,
      status: c.status,
      has_data: true,
      new_sign: a.new_sign,
      renewal: a.renewal,
      // 续签比：每一个新签后续带来多少次续费扣款，连包生意的核心质量指标
      renew_ratio: a.new_sign > 0 ? Number((a.renewal / a.new_sign).toFixed(2)) : null,
      refund_rate_pct: totalOrders > 0 ? Number(((a.refund / totalOrders) * 100).toFixed(2)) : null,
      terminate_rate_pct: totalOrders > 0 ? Number(((a.terminate / totalOrders) * 100).toFixed(2)) : null,
      complaint_count: complaintByCh.get(c.id) ?? null,
      gmv_amount: r2(a.gmv),
      actual_amount: r2(a.actual),
      // 回款率：有效金额里最终到账多少
      collect_rate_pct: a.gmv > 0 ? Number(((a.actual / a.gmv) * 100).toFixed(1)) : null,
      // 回传及时性：窗口内有多少天上报了
      report_days: reported,
      report_coverage_pct: Number(((reported / spanDays) * 100).toFixed(0)),
    });
  }
  out.sort((a, b) => (Number(b.has_data) - Number(a.has_data)) || ((b.gmv_amount || 0) - (a.gmv_amount || 0)));
  return { from, to, span_days: spanDays, channels: out, note: '全部由现有 CPS 日报算出，无需手工录入；客诉数来自客诉台账。' };
}

/**
 * 续费概览：从现有日报能算到的部分。
 * 说明：真正的 cohort（三月签的那批人现在还剩多少在扣）需要用户级数据，
 * 日报是按天聚合的推不出来。与其为此新建一张没人填得动的表，不如先把能看的月度概览看上。
 * 这里给的是"每月新签 vs 每月续费"的月度概览，先把能看的看上。
 */
async function getRenewalOverview({ from, to }) {
  const daily = await CpsDailyMetric.findAll({
    where: { stat_date: { [Op.between]: [from, to] } },
    attributes: ['stat_date', 'channel_id', 'new_sign_count', 'renewal_count',
      'renewal_refund_count', 'new_terminate_count', 'renewal_amount'],
    raw: true,
  });
  const channels = await CpsChannel.findAll({ attributes: ['id', 'name'], raw: true });
  const chName = new Map(channels.map((c) => [c.id, c.name]));

  const byMonth = new Map();
  for (const d of daily) {
    const m = String(d.stat_date).slice(0, 7);
    let a = byMonth.get(m);
    if (!a) { a = { month: m, new_sign: 0, renewal: 0, renewal_refund: 0, terminate: 0, renewal_amount: 0, byCh: new Map() }; byMonth.set(m, a); }
    a.new_sign += num(d.new_sign_count);
    a.renewal += num(d.renewal_count);
    a.renewal_refund += num(d.renewal_refund_count);
    a.terminate += num(d.new_terminate_count);
    a.renewal_amount += num(d.renewal_amount);
    a.byCh.set(d.channel_id, (a.byCh.get(d.channel_id) || 0) + num(d.new_sign_count));
  }

  const months = [...byMonth.values()].sort((a, b) => (a.month < b.month ? -1 : 1)).map((a) => ({
    month: a.month,
    new_sign: a.new_sign,
    renewal: a.renewal,
    renewal_refund: a.renewal_refund,
    terminate: a.terminate,
    renewal_amount: r2(a.renewal_amount),
    // 当月续费 / 当月新签：>1 说明在续池在吃老本，<1 说明新签供给还撑得住
    renew_to_new: a.new_sign > 0 ? Number((a.renewal / a.new_sign).toFixed(2)) : null,
    top_channel: [...a.byCh.entries()].sort((x, y) => y[1] - x[1])[0]
      ? chName.get([...a.byCh.entries()].sort((x, y) => y[1] - x[1])[0][0]) : null,
  }));

  return {
    months,
    note: '按月聚合自现有 CPS 日报。真正的分批留存（某月签约的那批人第 N 期还剩多少）需要用户级数据，'
      + '日报是按天汇总的推不出来；要做那一层得先有用户级或订阅级明细。',
  };
}

/**
 * 留成经济学 —— 「三七留成环」签名的数据源
 * ------------------------------------------------------------------
 * 为什么算得出：结算台账目前 0 行，但日报里躺着真实的实收金额。
 * 分成结构是固定的（我方留成 30%、不垫投放；渠道 70% 自垫投放靠续费回本），
 * 所以我方留成可以直接从实收推出来，不需要等结算单。
 *
 * 口径来源如实标注：现在 cps_settlements 没有对应模型、表也是空的，所以留成一律按
 * 默认比例推算（basis='default_share'）。这不是"结算确认的数字"，前端必须照此措辞，
 * 不能让人误以为已经对过账。结算台账真正启用后再把加权逻辑接进来。
 *
 * 冲量成本是从我方那 30% 里直接扣的利润减项，所以它侵蚀的是我方留成，不是 GMV。
 * 侵蚀率 = 冲量成本 / 我方留成 —— 这就是环上那道缺口。
 */
async function getShareEconomics({ from, to, defaultShare = 0.3 }) {
  const where = { stat_date: { [Op.between]: [from, to] }, deleted_at: null };
  const daily = await CpsDailyMetric.findAll({
    where,
    attributes: ['actual_amount', 'effective_amount', 'boost_cost', 'boost_order_count', 'spend_amount'],
    raw: true,
  });

  if (!daily.length) {
    return { has_data: false, from, to };
  }

  const gross = daily.reduce((a, d) => a + num(d.actual_amount), 0);
  const gmv = daily.reduce((a, d) => a + num(d.effective_amount), 0);
  const boostCost = daily.reduce((a, d) => a + num(d.boost_cost), 0);
  const boostOrders = daily.reduce((a, d) => a + num(d.boost_order_count), 0);
  const spend = daily.reduce((a, d) => a + num(d.spend_amount), 0);

  const oursGross = gross * defaultShare;
  const oursNet = oursGross - boostCost;
  // 录入完备度：这三列是迁移 007 新加的，没人填时相关结论必须标明不可用
  const filled = {
    boost_cost: daily.filter((d) => d.boost_cost != null).length,
    spend_amount: daily.filter((d) => d.spend_amount != null).length,
    total_rows: daily.length,
  };

  return {
    has_data: true,
    from,
    to,
    gmv: r2(gmv),
    gross_receipt: r2(gross),
    default_share: defaultShare,
    basis: 'default_share',
    our_share_gross: r2(oursGross),
    channel_share: r2(gross - oursGross),
    boost_cost: r2(boostCost),
    boost_orders: boostOrders,
    ad_spend: r2(spend),
    our_share_net: r2(oursNet),
    // 侵蚀率：冲量成本吃掉了我方留成的百分之多少
    erosion_pct: oursGross > 0 ? r2((boostCost / oursGross) * 100) : 0,
    effective_share_pct: gross > 0 ? r2((oursNet / gross) * 100) : 0,
    coverage: filled,
  };
}

module.exports = {
  getShareEconomics, getFlowDailyMerged, getProviderScorecard, getRenewalOverview,
  // 导出仅供单测锁死 NaN 守卫（审计 M-6）
  _internal: { positiveIntOrNull },
};
