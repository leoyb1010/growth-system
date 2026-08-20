/**
 * 客诉红线距离与触线倒计时
 * ------------------------------------------------------------------
 * 这是守线经济学的第一块：客诉率一旦触到支付通道的红线，就得买入无客诉订单对冲，
 * 而那笔钱是从我方那 30% 留成里直接扣的。所以红线不是合规指标，是利润指标 ——
 * 提前几天知道要触线，就有时间用自然手段（客服消解、退款策略）把真实客诉压下去，
 * 少花对冲的钱。
 *
 * 数据来源：cps_complaints（手工录入，通道方通报为主）+ cps_pay_channels.complaint_redline_bp。
 * 分母优先级：本条录入的 base_order_count → 同日该通道的投流日表订单数 → 同日全局日指标订单数。
 *   为什么要三层回落：客诉数据来自通道侧，订单数来自我们自己，两边未必同粒度。
 *   宁可用粗一点的分母也要给出一个数，但必须标明用的是哪一层（basis_level）。
 *
 * 全部只读，不写任何表。
 */
const { Op } = require('sequelize');
const {
  CpsComplaint, CpsPayChannel, CpsFlowDaily, CpsDailyMetric, CpsChannel,
} = require('../models');

// 观察窗口：红线一般按滚动周期考核，7 日既能压掉单日毛刺，又不至于迟钝
const ROLL_DAYS = 7;
// 斜率外推的取样窗口
const SLOPE_DAYS = 7;
// 倒计时最多外推多少天：再远的线性外推没有意义
const MAX_FORECAST_DAYS = 60;
// 距离红线多近算「临近」（比例）
const NEAR_RATIO = 0.8;

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

function dateMinus(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
}

/** 最小二乘斜率（每天变化多少万分点） */
function slope(points) {
  const n = points.length;
  if (n < 3) return 0;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let numr = 0, den = 0;
  for (const p of points) { numr += (p.x - mx) * (p.y - my); den += (p.x - mx) ** 2; }
  return den === 0 ? 0 : numr / den;
}

/**
 * 算某段时间内各支付通道的客诉率与红线距离。
 * @param {string} endDate 观察截止日
 * @param {number} days 观察天数（默认 ROLL_DAYS）
 */
async function getRedlineStatus(endDate, days = ROLL_DAYS) {
  const from = dateMinus(endDate, Math.max(days, SLOPE_DAYS, 30) - 1);

  const [payChannels, complaints, flows, metrics, channels] = await Promise.all([
    CpsPayChannel.findAll({ raw: true }),
    CpsComplaint.findAll({ where: { stat_date: { [Op.between]: [from, endDate] } }, raw: true }),
    CpsFlowDaily.findAll({ where: { stat_date: { [Op.between]: [from, endDate] } }, raw: true }),
    CpsDailyMetric.findAll({
      where: { stat_date: { [Op.between]: [from, endDate] } },
      attributes: ['stat_date', 'channel_id', 'new_sign_count', 'renewal_count'],
      raw: true,
    }),
    CpsChannel.findAll({ attributes: ['id', 'name'], raw: true }),
  ]);
  const chName = new Map(channels.map((c) => [c.id, c.name]));

  // 分母来源二、三层：按日聚合
  const flowOrdersByDayChannel = new Map();   // `${date}|${payChannelId}` -> orders
  for (const f of flows) {
    const k = `${f.stat_date}|${f.pay_channel_id ?? ''}`;
    flowOrdersByDayChannel.set(k, (flowOrdersByDayChannel.get(k) || 0) + num(f.order_count));
  }
  const globalOrdersByDay = new Map();
  for (const m of metrics) {
    globalOrdersByDay.set(m.stat_date, (globalOrdersByDay.get(m.stat_date) || 0)
      + num(m.new_sign_count) + num(m.renewal_count));
  }

  const out = [];
  for (const pc of payChannels) {
    if (pc.status && pc.status !== 'active') continue;
    const mine = complaints.filter((c) => c.pay_channel_id === pc.id);
    if (!mine.length && pc.complaint_redline_bp == null) continue;

    // 逐日算客诉率（万分比）
    const byDay = new Map();
    for (const c of mine) {
      const d = c.stat_date;
      let rec = byDay.get(d);
      if (!rec) { rec = { date: d, complaints: 0, base: 0, official: null, byChannel: new Map() }; byDay.set(d, rec); }
      rec.complaints += num(c.complaint_count);
      if (c.base_order_count != null) rec.base += num(c.base_order_count);
      if (c.official_rate_bp != null) rec.official = num(c.official_rate_bp);
      if (c.channel_id) rec.byChannel.set(c.channel_id, (rec.byChannel.get(c.channel_id) || 0) + num(c.complaint_count));
    }

    const daily = [...byDay.values()].map((rec) => {
      let base = rec.base, level = 'recorded';
      if (!base) {
        base = flowOrdersByDayChannel.get(`${rec.date}|${pc.id}`) || 0;
        level = base ? 'flow_daily' : level;
      }
      if (!base) { base = globalOrdersByDay.get(rec.date) || 0; level = base ? 'global_metrics' : 'none'; }
      // 官方口径优先：通道方怎么算的，红线就按他们的数判
      const rate = rec.official != null ? rec.official : (base > 0 ? (rec.complaints / base) * 10000 : null);
      return {
        date: rec.date,
        complaints: rec.complaints,
        base_orders: base || null,
        rate_bp: rate == null ? null : Number(rate.toFixed(2)),
        basis_level: rec.official != null ? 'official' : level,
        by_channel: [...rec.byChannel.entries()]
          .map(([id, n]) => ({ channel_id: id, name: chName.get(id) || `#${id}`, complaints: n }))
          .sort((a, b) => b.complaints - a.complaints),
      };
    }).sort((a, b) => (a.date < b.date ? -1 : 1));

    // 滚动窗口内的合计客诉率
    const winFrom = dateMinus(endDate, days - 1);
    const win = daily.filter((d) => d.date >= winFrom);
    const winComplaints = win.reduce((s, d) => s + d.complaints, 0);
    const winBase = win.reduce((s, d) => s + (d.base_orders || 0), 0);
    const officialWin = win.filter((d) => d.basis_level === 'official').map((d) => d.rate_bp);
    const rollingRate = officialWin.length
      ? Number((officialWin.reduce((s, v) => s + v, 0) / officialWin.length).toFixed(2))
      : (winBase > 0 ? Number(((winComplaints / winBase) * 10000).toFixed(2)) : null);

    const redline = pc.complaint_redline_bp == null ? null : num(pc.complaint_redline_bp);
    const ratio = (redline && rollingRate != null) ? rollingRate / redline : null;

    // 触线倒计时：用近 SLOPE_DAYS 天的日客诉率做线性外推
    let daysToRedline = null, trendPerDay = null;
    if (redline && rollingRate != null) {
      const slopeFrom = dateMinus(endDate, SLOPE_DAYS - 1);
      const pts = daily.filter((d) => d.date >= slopeFrom && d.rate_bp != null)
        .map((d) => ({ x: daysBetween(slopeFrom, d.date), y: d.rate_bp }));
      const k = slope(pts);
      trendPerDay = Number(k.toFixed(4));
      if (rollingRate >= redline) daysToRedline = 0;                 // 已经在线上或线外
      else if (k > 0) {
        const d = (redline - rollingRate) / k;
        daysToRedline = d <= MAX_FORECAST_DAYS ? Math.ceil(d) : null;
      }
    }

    // 谁贡献的客诉（窗口内合计）
    const byChannel = new Map();
    for (const d of win) for (const c of d.by_channel) byChannel.set(c.name, (byChannel.get(c.name) || 0) + c.complaints);
    const top = [...byChannel.entries()].map(([name, n]) => ({ name, complaints: n }))
      .sort((a, b) => b.complaints - a.complaints).slice(0, 3);

    out.push({
      pay_channel_id: pc.id,
      pay_channel: pc.name,
      redline_bp: redline,
      rolling_rate_bp: rollingRate,
      rolling_days: days,
      window_complaints: winComplaints,
      window_base_orders: winBase || null,
      ratio_to_redline: ratio == null ? null : Number(ratio.toFixed(3)),
      status: ratio == null ? 'unknown' : ratio >= 1 ? 'over' : ratio >= NEAR_RATIO ? 'near' : 'safe',
      trend_bp_per_day: trendPerDay,
      days_to_redline: daysToRedline,
      basis_note: win.length ? `分母口径：${[...new Set(win.map((d) => d.basis_level))].join('/')}` : '窗口内无客诉记录',
      top_contributors: top,
      daily,
      redline_action: pc.redline_action || null,
    });
  }

  // 危险的排前面
  const rank = { over: 0, near: 1, safe: 2, unknown: 3 };
  out.sort((a, b) => (rank[a.status] - rank[b.status])
    || ((a.days_to_redline ?? 9999) - (b.days_to_redline ?? 9999)));

  return {
    date: endDate,
    rolling_days: days,
    channels: out,
    summary: {
      total: out.length,
      over: out.filter((c) => c.status === 'over').length,
      near: out.filter((c) => c.status === 'near').length,
      unknown: out.filter((c) => c.status === 'unknown').length,
    },
  };
}

/** 写成人话，供哨兵简报引用 */
function formatRedline(result) {
  const risky = result.channels.filter((c) => c.status === 'over' || c.status === 'near'
    || (c.days_to_redline != null && c.days_to_redline <= 14));
  if (!risky.length) return '';
  const lines = ['', '· 客诉红线'];
  for (const c of risky) {
    const label = c.status === 'over' ? '已触线' : c.status === 'near' ? '临近' : '趋势逼近';
    const cd = c.days_to_redline === 0 ? '已在线上'
      : c.days_to_redline != null ? `预计 ${c.days_to_redline} 天后触线` : '趋势平稳';
    lines.push(`  ${c.pay_channel}｜${label} ${c.rolling_rate_bp ?? '—'}‱ / 红线 ${c.redline_bp}‱，${cd}`);
    if (c.top_contributors.length) {
      lines.push(`    主要来源：${c.top_contributors.map((t) => `${t.name} ${t.complaints} 件`).join('；')}`);
    }
  }
  return lines.join('\n');
}

module.exports = { getRedlineStatus, formatRedline, _internal: { slope, dateMinus, daysBetween, ROLL_DAYS, NEAR_RATIO } };
