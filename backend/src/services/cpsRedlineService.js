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
  CpsComplaint, CpsPayChannel, CpsDailyMetric, CpsChannel,
} = require('../models');

// 观察窗口：红线一般按滚动周期考核，7 日既能压掉单日毛刺，又不至于迟钝
const ROLL_DAYS = 7;
// 斜率外推的取样窗口
const SLOPE_DAYS = 7;
// 倒计时最多外推多少天：再远的线性外推没有意义
const MAX_FORECAST_DAYS = 60;
// 距离红线多近算「临近」（比例）
const NEAR_RATIO = 0.8;
// 窗口内至少要有多大比例的天数拿得到「通道级分母」，才敢下安全/临近/触线的判断。
// 覆盖不足时一律判 unknown —— 一个早警工具最不能做的事，就是拿不确定的数说"安全"。
const MIN_COVERAGE = 0.5;

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

function dateMinus(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
function daysBetween(a, b) {
  return Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 86400000);
}

/**
 * 最小二乘拟合，返回 { k 斜率, b 截距 }；点数不足或无横向散布时返回 null。
 * 必须给出截距：倒计时的起点要用「回归在最后一天的拟合值」，
 * 用滚动均值当起点会滞后约 (n-1)/2 天，系统性高估剩余天数。
 */
function fitLine(points) {
  const n = points.length;
  if (n < 3) return null;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let numr = 0, den = 0;
  for (const p of points) { numr += (p.x - mx) * (p.y - my); den += (p.x - mx) ** 2; }
  if (den === 0) return null;
  const k = numr / den;
  return { k, b: my - k * mx };
}

/** 兼容旧调用与测试：只要斜率 */
function slope(points) {
  const f = fitLine(points);
  return f ? f.k : 0;
}

/**
 * 算某段时间内各支付通道的客诉率与红线距离。
 * @param {string} endDate 观察截止日
 * @param {number} days 观察天数（默认 ROLL_DAYS）
 */
async function getRedlineStatus(endDate, days = ROLL_DAYS) {
  const from = dateMinus(endDate, Math.max(days, SLOPE_DAYS, 30) - 1);

  const [payChannels, complaints, flows, channels] = await Promise.all([
    CpsPayChannel.findAll({ raw: true }),
    CpsComplaint.findAll({
      where: { stat_date: { [Op.between]: [from, endDate] } },
      order: [['stat_date', 'ASC'], ['id', 'ASC']],   // 定序：同日多条官方率取最后录入的那条，结果可复现
      raw: true,
    }),
    // v1.74 起投流维度并入日报表(迁移 007),通道级分母直接读 pay_channel_id 标注行。
    // 2026-08-22 事故教训:这里曾引用已退役的 CpsFlowDaily 模型 → require 得 undefined
    // → 每次调用抛错 → 接口 500、哨兵红线段被 catch 静默吞掉,「触线倒计时」实际停摆。
    // 引用已删模型这种错必须由启动自检拦住,见 app.js 的模型完整性检查。
    CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
      where: { stat_date: { [Op.between]: [from, endDate] }, pay_channel_id: { [Op.ne]: null } },
      attributes: ['stat_date', 'pay_channel_id', 'effective_count'],
      raw: true,
    }),
    CpsChannel.findAll({ attributes: ['id', 'name'], raw: true }),
  ]);
  const chName = new Map(channels.map((c) => [c.id, c.name]));

  // 分母来源二、三层：按日聚合
  const flowOrdersByDayChannel = new Map();   // `${date}|${payChannelId}` -> 有效订单数
  for (const f of flows) {
    const k = `${f.stat_date}|${f.pay_channel_id}`;
    flowOrdersByDayChannel.set(k, (flowOrdersByDayChannel.get(k) || 0) + num(f.effective_count));
  }
  // 注意：这里刻意不再构建「全局订单数」作为兜底分母。
  // 全局数含所有支付通道，拿它当单条通道的分母会把客诉率算低几十倍
  // （实测：某通道 1000 单 10 件客诉=100‱，回落到全局 50000 单 → 算成 2‱），
  // 红线 50‱ 时本该「已触线」却判成「安全」—— 对早警工具而言是纯假阴性发生器。
  // 拿不到通道级分母就诚实地说"不知道"，不许猜。

  const out = [];
  for (const pc of payChannels) {
    if (pc.status && pc.status !== 'active') continue;
    const mine = complaints.filter((c) => c.pay_channel_id === pc.id);
    if (!mine.length && pc.complaint_redline_bp == null) continue;

    // ── 逐日归集。关键：覆盖整个窗口的每一天，而不是"有客诉记录的那些天"。
    // 只按客诉行建日序列会让零客诉日的订单数完全不进分母 —— 健康通道的常态就是
    // 多数日零客诉且没人录行，于是分母只剩下出事那几天，客诉率被系统性抬高数倍
    // （实测 7 天各 1 万单、仅 2 天共 6 件客诉 → 算成 3.0‱ 判 over，真值 0.86‱）。
    const byDay = new Map();
    for (const c of mine) {
      const d = c.stat_date;
      let rec = byDay.get(d);
      if (!rec) { rec = { complaints: 0, recordedBase: 0, official: null, byChannel: new Map() }; byDay.set(d, rec); }
      rec.complaints += num(c.complaint_count);
      if (c.base_order_count != null) rec.recordedBase += num(c.base_order_count);
      // 查询已按 (stat_date, id) 定序，同日多条官方率取最后录入的那条，结果可复现
      if (c.official_rate_bp != null) rec.official = num(c.official_rate_bp);
      if (c.channel_id) rec.byChannel.set(c.channel_id, (rec.byChannel.get(c.channel_id) || 0) + num(c.complaint_count));
    }

    const winFrom = dateMinus(endDate, days - 1);
    const daily = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = dateMinus(endDate, i);
      const rec = byDay.get(date) || { complaints: 0, recordedBase: 0, official: null, byChannel: new Map() };
      // 分母只认通道级来源，拿不到就是 null（不再拿全局订单数顶替）
      let base = null, level = 'none';
      if (rec.recordedBase > 0) { base = rec.recordedBase; level = 'recorded'; }
      else {
        const flowBase = flowOrdersByDayChannel.get(`${date}|${pc.id}`) || 0;
        if (flowBase > 0) { base = flowBase; level = 'flow_daily'; }
      }
      const selfRate = base ? (rec.complaints / base) * 10000 : null;
      daily.push({
        date,
        complaints: rec.complaints,
        base_orders: base,
        basis_level: rec.official != null ? 'official' : level,
        official_rate_bp: rec.official,
        rate_bp: rec.official != null ? Number(rec.official.toFixed(2))
          : (selfRate == null ? null : Number(selfRate.toFixed(2))),
        by_channel: [...rec.byChannel.entries()]
          .map(([id, n]) => ({ channel_id: id, name: chName.get(id) || `#${id}`, complaints: n }))
          .sort((a, b) => b.complaints - a.complaints),
      });
    }

    // ── 滚动客诉率。官方口径与自算口径分开算，绝不混：
    // 老写法是"窗口内只要出现过一条官方率，就丢掉全部自算日、只对官方那几天取平均"，
    // 官方通报本就是周期性到达而非每日，于是 6 天自算 9‱ + 1 天官方 0.5‱
    // → 结论直接从 over 翻成 safe，而展示出来的分子分母还对不上。
    const win = daily;
    const officialDays = win.filter((d) => d.official_rate_bp != null);
    const selfDays = win.filter((d) => d.official_rate_bp == null && d.base_orders);
    const officialCoverage = win.length ? officialDays.length / win.length : 0;
    const selfCoverage = win.length ? selfDays.length / win.length : 0;

    let rollingRate = null, rateBasis = 'none', coverage = 0;
    if (officialCoverage >= MIN_COVERAGE) {
      // 官方率按当日订单量加权（拿得到分母才加权），等权平均会犯 Simpson 式失真：
      // 6 天 0.5‱ 加 1 天小样本 100‱ 等权平均 = 14.7‱，凭空误报 over。
      const wsum = officialDays.reduce((t, d) => t + (d.base_orders || 0), 0);
      rollingRate = wsum > 0
        ? officialDays.reduce((t, d) => t + d.official_rate_bp * (d.base_orders || 0), 0) / wsum
        : officialDays.reduce((t, d) => t + d.official_rate_bp, 0) / officialDays.length;
      rateBasis = 'official'; coverage = officialCoverage;
    } else if (selfCoverage >= MIN_COVERAGE) {
      // 池化计算（总客诉 / 总分母），不是"逐日率再平均"
      const c = selfDays.reduce((t, d) => t + d.complaints, 0);
      const b = selfDays.reduce((t, d) => t + d.base_orders, 0);
      rollingRate = b > 0 ? (c / b) * 10000 : null;
      rateBasis = 'computed'; coverage = selfCoverage;
    }
    if (rollingRate != null) rollingRate = Number(rollingRate.toFixed(2));

    const redline = pc.complaint_redline_bp == null ? null : num(pc.complaint_redline_bp);
    // 用 != null 而非真值判断：红线配成 0（零容忍）时 `redline &&` 会当成"没配"，
    // 于是 5‱ 的客诉一声不响。
    const hasRedline = redline != null;
    const ratio = (hasRedline && redline > 0 && rollingRate != null) ? rollingRate / redline
      : (hasRedline && redline === 0 && rollingRate != null) ? (rollingRate > 0 ? Infinity : 0) : null;

    let status;
    if (!hasRedline) status = 'no_redline';
    else if (rollingRate == null) status = 'unknown';
    else if (ratio >= 1) status = 'over';
    else if (ratio >= NEAR_RATIO) status = 'near';
    else status = 'safe';

    // ── 触线倒计时。起点必须是回归在最后一天的拟合值，不能用滚动均值：
    // 均值滞后约 (n-1)/2 天，配上日斜率会系统性高估剩余天数
    // （实测日率 1.0→2.2、红线 3：按均值算 7 天，按当日水平算 4 天，恒多报 3 天）。
    let daysToRedline = null, trendPerDay = null, trendNote = null;
    if (hasRedline && rollingRate != null) {
      const slopeFrom = dateMinus(endDate, SLOPE_DAYS - 1);
      const pts = win.filter((d) => d.date >= slopeFrom && d.rate_bp != null)
        .map((d) => ({ x: daysBetween(slopeFrom, d.date), y: d.rate_bp }));
      const fit = fitLine(pts);
      if (!fit) { trendNote = 'insufficient'; }
      else {
        trendPerDay = Number(fit.k.toFixed(4));
        const lastX = Math.max(...pts.map((p) => p.x));
        const current = fit.b + fit.k * lastX;      // 拟合在最后一天的水平
        if (ratio != null && ratio >= 1) { daysToRedline = 0; trendNote = 'over'; }
        else if (fit.k <= 0) { trendNote = fit.k === 0 ? 'flat' : 'declining'; }
        else {
          const d = (redline - current) / fit.k;
          if (d <= 0) { daysToRedline = 0; trendNote = 'over'; }
          else if (d <= MAX_FORECAST_DAYS) { daysToRedline = Math.ceil(d); trendNote = 'rising'; }
          else { trendNote = 'beyond_horizon'; }
        }
      }
    }

    const winComplaints = win.reduce((t, d) => t + d.complaints, 0);
    const winBase = win.reduce((t, d) => t + (d.base_orders || 0), 0);

    const byChannel = new Map();
    for (const d of win) for (const c of d.by_channel) byChannel.set(c.name, (byChannel.get(c.name) || 0) + c.complaints);
    const top = [...byChannel.entries()].map(([name, n]) => ({ name, complaints: n }))
      .sort((a, b) => b.complaints - a.complaints).slice(0, 3);

    const noDenomDays = win.filter((d) => d.rate_bp == null).length;
    out.push({
      pay_channel_id: pc.id,
      pay_channel: pc.name,
      redline_bp: redline,
      rolling_rate_bp: rollingRate,
      rate_basis: rateBasis,            // official | computed | none
      coverage_pct: Number((coverage * 100).toFixed(0)),
      rolling_days: days,
      window_complaints: winComplaints,
      window_base_orders: winBase || null,
      ratio_to_redline: ratio == null || !Number.isFinite(ratio) ? null : Number(ratio.toFixed(3)),
      status,
      trend_bp_per_day: trendPerDay,
      trend_note: trendNote,
      days_to_redline: daysToRedline,
      basis_note: rateBasis === 'official' ? `按通道方通报口径（覆盖 ${Math.round(coverage * 100)}% 天）`
        : rateBasis === 'computed' ? `自算：窗口内 ${winComplaints} 件 / ${winBase} 单（覆盖 ${Math.round(coverage * 100)}% 天）`
          : `窗口内 ${noDenomDays}/${win.length} 天拿不到该通道的订单数，无法计算客诉率`,
      top_contributors: top,
      daily,
      redline_action: pc.redline_action || null,
    });
  }

  // 危险的排前面
  const rank = { over: 0, near: 1, no_redline: 2, unknown: 3, safe: 4 };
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
      no_redline: out.filter((c) => c.status === 'no_redline').length,
    },
  };
}

/** 写成人话，供哨兵简报引用 */
function formatRedline(result) {
  const lines = [];
  // 有客诉却没配红线：老写法判 unknown 且被排到最后、又不在渲染名单里，
  // 于是一个配置遗漏换来彻底静默 —— 恰恰是最该喊的场景。
  const noRedline = result.channels.filter((c) => c.status === 'no_redline' && c.window_complaints > 0);
  const noDenom = result.channels.filter((c) => c.status === 'unknown' && c.window_complaints > 0);
  const risky = result.channels.filter((c) => c.status === 'over' || c.status === 'near'
    || (c.days_to_redline != null && c.days_to_redline <= 14));

  if (!risky.length && !noRedline.length && !noDenom.length) return '';
  lines.push('', '· 客诉红线');

  for (const c of risky) {
    const label = c.status === 'over' ? '已触线' : c.status === 'near' ? '临近' : '趋势逼近';
    // 把"样本不足/在降/持平/超出外推区间"分开说：老写法把三种情况一律渲染成
    // "趋势平稳"，风险工具把"判断不了"说成"平稳"就是假性安心。
    const cd = c.days_to_redline === 0 ? '已在线上'
      : c.days_to_redline != null ? `按当前趋势约 ${c.days_to_redline} 天后触线`
        : c.trend_note === 'declining' ? '趋势在回落'
          : c.trend_note === 'flat' ? '趋势持平'
            : c.trend_note === 'beyond_horizon' ? `上升很慢（${c.trend_bp_per_day}‱/天），${MAX_FORECAST_DAYS} 天内不会触线`
              : '样本不足，判断不了趋势';
    lines.push(`  ${c.pay_channel}｜${label} ${c.rolling_rate_bp ?? '—'}‱ / 红线 ${c.redline_bp}‱，${cd}`);
    lines.push(`    ${c.basis_note}`);
    if (c.top_contributors.length) {
      lines.push(`    主要来源：${c.top_contributors.map((t) => `${t.name} ${t.complaints} 件`).join('；')}`);
    }
  }
  for (const c of noRedline) {
    lines.push(`  ${c.pay_channel}｜窗口内 ${c.window_complaints} 件客诉，但这条通道还没配客诉红线 → 无法判断距离，请在「支付通道」里补。`);
  }
  for (const c of noDenom) {
    lines.push(`  ${c.pay_channel}｜窗口内 ${c.window_complaints} 件客诉，但${c.basis_note} → 无法判断，请在客诉录入时填当期订单数。`);
  }
  return lines.join('\n');
}

module.exports = { getRedlineStatus, formatRedline, _internal: { slope, fitLine, dateMinus, daysBetween, ROLL_DAYS, NEAR_RATIO, MIN_COVERAGE } };
