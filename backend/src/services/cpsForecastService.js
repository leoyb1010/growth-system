/**
 * CPS 连包投流 · 经营预测服务
 *
 * 设计要点（与产品同事/管理层口径一致）：
 *  1. 把"实收(actual_amount)"拆成两条流：
 *     - 续费流(连包地板)：相对稳定，作为"不投也跑得动"的底盘；
 *     - 新签流(弹性部分)：波动源，单独估趋势，也是 What-if 的旋钮。
 *     两条流按毛额占比分摊售后退款，使其之和精确等于看板的 actual_amount。
 *  2. 用"近窗稳健均值(截尾均值)"做基准，而不是单点增速——抗掉单周尖峰。
 *  3. 趋势用最小二乘拟合 + 阻尼衰减，避免把短期斜率复利成长期幻觉。
 *  4. 输出 P25/P50/P75 区间 + 置信度，而不是假装精确的单值。
 *  5. What-if：拨动新签强度/生效起点/是否恢复（可选续费衰减），看对各周期的冲击。
 *
 * 纯增量模块：不改动 cpsDashboardService 等既有逻辑。
 */
const { Op, fn, col, literal } = require('sequelize');
const { CpsDailyMetric, CpsProduct } = require('../models');

/**
 * CPS 日流速模型的子版本号（2026-09-03 池补水量纲修正后 v2）。
 * 与公司级 forecastSnapshotService.MODEL_VERSION 解耦：CPS 改口径不该把公司级预测的
 * 7 日对比一起切断，反之亦然。改本文件里任何影响数值的公式都必须 bump 它，
 * 并请主控同步 bump 全局 MODEL_VERSION（快照层不归本模块管）。
 * v3（2026-09-04）：poolInflowRatio 不再把「近 14 天新签测得为 0」当成「缺口径」——
 *   零供给的池子按留存衰减走（此前平推续费地板，深圳指尖 Q4 高估 1.8 倍）。
 */
const CPS_MODEL_VERSION = 'cps-daily-v3';

const MS_DAY = 86400000;
const LOOKBACK_DAYS = 60;        // 取最近 60 天作为可用历史窗口
const RENEWAL_WINDOW = 28;       // 续费基准窗口（更长更稳）
const NEWSIGN_WINDOW = 14;       // 新签基准窗口（更短更敏感）
const TRIM_RATIO = 0.1;          // 截尾比例（去掉上下各 10%）
const DAMP = 0.9;                // 趋势阻尼系数
const Z_IQR = 0.674;             // P25/P75 对应的 ±0.674σ（四分位带）

/* ----------------------------- 日期工具 ----------------------------- */
function toDateStr(date) {
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}
function parseDate(value) {
  return new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
}
function addDays(value, days) {
  const d = parseDate(value);
  d.setUTCDate(d.getUTCDate() + days);
  return toDateStr(d);
}
function daysBetween(start, end) {
  return Math.round((parseDate(end) - parseDate(start)) / MS_DAY);
}
// 方言安全：DB 取出的 stat_date 在 sqlite 是 'YYYY-MM-DD' 字符串，在 Postgres 可能是 Date 对象。
// 统一归一为 'YYYY-MM-DD'（Date 用本地日历位，与看板 normalizeStatDate 口径一致，避免时区错位）。
function normalizeDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, '0'), String(value.getDate()).padStart(2, '0')].join('-');
  }
  return String(value).slice(0, 10);
}
function quarterOf(month0) {
  return Math.floor(month0 / 3); // 0..3
}

/* --------------------------- 统计小工具 --------------------------- */
function trimmedMean(values) {
  const arr = values.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!arr.length) return 0;
  const cut = Math.floor(arr.length * TRIM_RATIO);
  const kept = arr.length - 2 * cut > 0 ? arr.slice(cut, arr.length - cut) : arr;
  return kept.reduce((s, v) => s + v, 0) / kept.length;
}
function stdDev(values) {
  const arr = values.filter((v) => Number.isFinite(v));
  if (arr.length < 2) return 0;
  const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
  const variance = arr.reduce((s, v) => s + (v - mean) ** 2, 0) / (arr.length - 1);
  return Math.sqrt(variance);
}
function median(values) {
  const arr = values.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!arr.length) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}
// 最小二乘：返回 { slope(每日), intercept, r2 }
function linearFit(values) {
  const n = values.length;
  if (n < 3) return { slope: 0, intercept: values[0] || 0, r2: 0 };
  let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sx += i; sy += values[i]; sxx += i * i; sxy += i * values[i]; syy += values[i] * values[i];
  }
  const denom = n * sxx - sx * sx;
  if (denom === 0) return { slope: 0, intercept: sy / n, r2: 0 };
  const slope = (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;
  const ssTot = syy - (sy * sy) / n;
  const ssRes = values.reduce((s, y, i) => s + (y - (intercept + slope * i)) ** 2, 0);
  const r2 = ssTot > 0 ? Math.max(0, 1 - ssRes / ssTot) : 0;
  return { slope, intercept, r2 };
}
function round2(v) { return Number((Number(v) || 0).toFixed(2)); }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// 周内效应：按周几估计日流水相对系数(均值归一)。样本不足或波动异常时回退 1。
// 只用于逐日投影的"日内分布"，对整季/整年合计近似中性(系数均值≈1)，主要提升周级曲线贴合度。
function weekdayFactors(series) {
  const buckets = Array.from({ length: 7 }, () => []);
  for (const r of series) {
    const v = Number(r.actual_amount);
    if (!Number.isFinite(v) || v < 0) continue;
    buckets[parseDate(r.date).getUTCDay()].push(v);
  }
  const overall = trimmedMean(series.map((r) => r.actual_amount).filter((v) => v >= 0));
  if (!(overall > 0)) return null;
  const factors = buckets.map((b) => (b.length >= 3 ? clamp(trimmedMean(b) / overall, 0.5, 1.6) : 1));
  // 全部回退 1 时视为无效，不输出
  if (factors.every((f) => f === 1)) return null;
  // 均值归一，保证长周期合计不被系数整体偏移
  const mean = factors.reduce((s, f) => s + f, 0) / 7;
  return factors.map((f) => Number((f / mean).toFixed(4)));
}

/* ----------------------- 维度过滤（含数据范围） ----------------------- */
function parseIds(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(Number).filter(Boolean);
  return String(value).split(',').map(Number).filter(Boolean);
}
function buildWhere({ channel_ids, product_ids }, windowStart, asOf) {
  const where = { deleted_at: null, stat_date: { [Op.between]: [windowStart, asOf] } };
  const ch = parseIds(channel_ids);
  const pr = parseIds(product_ids);
  if (ch.length) where.channel_id = { [Op.in]: ch };
  if (pr.length) where.product_id = { [Op.in]: pr };
  return where;
}

/* ------------------------- 取按日聚合的历史 ------------------------- */
async function loadDailySeries(filters, windowStart, asOf) {
  const rows = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: buildWhere(filters, windowStart, asOf),
    attributes: [
      'stat_date',
      [fn('COALESCE', fn('SUM', col('new_sign_amount')), 0), 'new_sign_amount'],
      [fn('COALESCE', fn('SUM', col('new_refund_amount')), 0), 'new_refund_amount'],
      [fn('COALESCE', fn('SUM', col('renewal_amount')), 0), 'renewal_amount'],
      [fn('COALESCE', fn('SUM', col('renewal_refund_amount')), 0), 'renewal_refund_amount'],
      [fn('COALESCE', fn('SUM', col('actual_amount')), 0), 'actual_amount'],
      [fn('COALESCE', fn('SUM', col('new_sign_count')), 0), 'new_sign_count'],
      [fn('COALESCE', fn('SUM', col('new_refund_count')), 0), 'new_refund_count'],
      [fn('COALESCE', fn('SUM', col('renewal_count')), 0), 'renewal_count'],
    ],
    group: ['stat_date'],
    order: [['stat_date', 'ASC']],
    raw: true,
  });

  // 把每天拆成 续费净额 / 新签净额，两者之和 = actual_amount（按毛额占比分摊售后退款）
  return rows.map((r) => {
    const newGross = Number(r.new_sign_amount) || 0;
    const renewGross = Number(r.renewal_amount) || 0;
    const actual = Number(r.actual_amount) || 0;
    const gross = newGross + renewGross;
    // 售后退款等隐含扣减 = 毛额 - 实收（>=0），按占比分摊回两条流
    const deduction = gross - actual;
    const newShare = gross > 0 ? newGross / gross : 0.5;
    const newsign_net = newGross - deduction * newShare;
    const renewal_net = renewGross - deduction * (1 - newShare);
    return {
      date: normalizeDate(r.stat_date),
      actual_amount: actual,
      newsign_net,
      renewal_net,
      // 毛额与订单数：池补水量纲修正要用「新签单 × keep × r × 续费 ARPU」这条链路，
      // 只有金额是算不出来的（2026-09-03 审计 S-1）。
      new_sign_gross: newGross,
      renewal_gross: renewGross,
      new_sign_count: Number(r.new_sign_count) || 0,
      new_refund_count: Number(r.new_refund_count) || 0,
      renewal_count: Number(r.renewal_count) || 0,
    };
  });
}

// 统计 [start, end] 区间内的实收合计（含 1-4 月的整月汇总行，不受模型窗口限制）
async function sumActual(filters, start, end) {
  const row = await CpsDailyMetric.findOne({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: buildWhere(filters, start, end),
    attributes: [[fn('COALESCE', fn('SUM', col('actual_amount')), 0), 'amt']],
    raw: true,
  });
  return Number(row?.amt) || 0;
}

// 按产品线拆分窗口内的净日均（用于产品线视图 + "停某条线"的目标份额计算）
async function loadProductBreakdown(filters, windowStart, asOf) {
  const rows = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: buildWhere(filters, windowStart, asOf),
    attributes: [
      'product_id',
      [fn('COALESCE', fn('SUM', col('new_sign_amount')), 0), 'new_sign_amount'],
      [fn('COALESCE', fn('SUM', col('renewal_amount')), 0), 'renewal_amount'],
      [fn('COALESCE', fn('SUM', col('actual_amount')), 0), 'actual_amount'],
      [fn('COUNT', fn('DISTINCT', col('stat_date'))), 'days'],
    ],
    include: [{ model: CpsProduct, as: 'product', attributes: ['id', 'name'] }],
    group: ['CpsDailyMetric.product_id', 'product.id', 'product.name'],
    raw: true,
    nest: true,
  });
  return rows.map((r) => {
    const gNew = Number(r.new_sign_amount) || 0;
    const gRen = Number(r.renewal_amount) || 0;
    const act = Number(r.actual_amount) || 0;
    const gross = gNew + gRen;
    const ded = Math.max(0, gross - act);             // 售后退款隐含扣减
    const ns = gross > 0 ? gNew / gross : 0.5;
    const days = Number(r.days) || 1;
    return {
      product_id: Number(r.product_id),
      name: r.product?.name || `产品${r.product_id}`,
      newsign_daily: (gNew - ded * ns) / days,
      renewal_daily: (gRen - ded * (1 - ns)) / days,
    };
  });
}

// 构建周序列（供前端"实际→预测分叉图"）：历史实际 + 未来基准/情景预测，按 7 天分桶
function buildWeeklySeries(series, asOf, end, model, scenario) {
  const actualMap = new Map(series.map((r) => [r.date, r.actual_amount]));
  const start = series.length ? series[0].date : addDays(asOf, -28);
  const weeks = new Map();
  const totalDays = daysBetween(start, end) + 1;
  for (let i = 0; i < totalDays; i++) {
    const dateStr = addDays(start, i);
    const wk = Math.floor(daysBetween(start, dateStr) / 7);
    let b = weeks.get(wk);
    if (!b) { b = { week: addDays(start, wk * 7), actual: 0, baseline: 0, scenario: 0, hasActual: false, hasProj: false }; weeks.set(wk, b); }
    if (dateStr <= asOf) {
      if (actualMap.has(dateStr)) { b.actual += actualMap.get(dateStr); b.hasActual = true; }
    } else {
      const day = projectDay(daysBetween(asOf, dateStr), dateStr, model, scenario);
      b.baseline += day.baseline; b.scenario += day.scenario; b.hasProj = true;
    }
  }
  return Array.from(weeks.values()).map((b) => ({
    week: b.week,
    actual: b.hasActual ? round2(b.actual) : null,
    baseline: b.hasProj ? round2(b.baseline) : null,
    scenario: b.hasProj ? round2(b.scenario) : null,
  }));
}

/* --------------------------- 周期定义 --------------------------- */
// 返回包含 asOf 的"本季度 / 本半年 / 本年度" + 紧邻的"下季度"
function buildHorizons(asOf) {
  const d = parseDate(asOf);
  const year = d.getUTCFullYear();
  const m0 = d.getUTCMonth();
  const q = quarterOf(m0); // 0..3

  const qStart = toDateStr(new Date(Date.UTC(year, q * 3, 1)));
  const qEnd = toDateStr(new Date(Date.UTC(year, q * 3 + 3, 0)));

  // 下季度（跨年顺延）
  const nq = (q + 1) % 4;
  const nqYear = q === 3 ? year + 1 : year;
  const nqStart = toDateStr(new Date(Date.UTC(nqYear, nq * 3, 1)));
  const nqEnd = toDateStr(new Date(Date.UTC(nqYear, nq * 3 + 3, 0)));

  // 本半年
  const half = m0 < 6 ? 0 : 1;
  const hStart = toDateStr(new Date(Date.UTC(year, half * 6, 1)));
  const hEnd = toDateStr(new Date(Date.UTC(year, half * 6 + 6, 0)));

  return [
    { key: 'current_quarter', label: '本季度', start: qStart, end: qEnd },
    { key: 'next_quarter', label: '下季度', start: nqStart, end: nqEnd },
    { key: 'half_year', label: '本半年度', start: hStart, end: hEnd },
    { key: 'full_year', label: '本年度', start: `${year}-01-01`, end: `${year}-12-31` },
  ];
}

/* --------------------------- 情景归一化 --------------------------- */
function normalizeScenario(scenario = {}, asOf) {
  const factor = scenario.new_sign_factor;
  return {
    new_sign_factor: Number.isFinite(Number(factor)) ? clamp(Number(factor), 0, 5) : 1,
    effective_from: scenario.effective_from ? String(scenario.effective_from).slice(0, 10) : addDays(asOf, 1),
    recover_after_days: Number.isFinite(Number(scenario.recover_after_days)) && Number(scenario.recover_after_days) > 0
      ? Math.round(Number(scenario.recover_after_days)) : null,
    // 续费衰减（每月侵蚀比例 0~1），默认 0=不衰减；独立于新签因子，从情景生效日起生效
    renewal_decay_monthly: Number.isFinite(Number(scenario.renewal_decay_monthly))
      ? clamp(Number(scenario.renewal_decay_monthly), 0, 1) : 0,
    // 情景作用的产品线（空=作用于全部产品；用于"停某条产品线"）
    target_product_ids: parseIds(scenario.target_product_ids),
  };
}

/* ------------------- 池补水比：按「月」算，不按「日」算 ------------------- */
/**
 * 维持续费池所需的补水 vs 当期新签实际能补的水，两者都按**月**算。
 *
 * ── 修的是什么（2026-09-03 审计 S-1，主控用生产数据亲验）──
 * 旧实现：
 *     needInflow(日) = renewal_daily × (1 − r^(1/30))
 *     baseRatio      = min(1, newsign_daily(金额) / needInflow)
 * 三处量纲错位叠在一起：
 *   ① 池子的泄漏按「日几何」算 —— r^(1/30) 让每日泄漏只有 1.2%，
 *      而真正要补的是**整月**的 (1 − r) ≈ 24%，被低估约 20–26 倍；
 *   ② 分子是「当日新签**金额**」，分母是「续费池**每日应补的续费额**」，
 *      两边不是同一件商品：一笔 49.9 元的新签，下个月只会带来 r × 39.5 元的续费；
 *   ③ 于是 baseRatio 恒等于 1，续费衰减从上线起**从未触发过**。
 * 生产实测（2026-09-02 锚点）：needInflow 2,554 元/日 vs newsign_daily 12,148 元/日，
 * 8 月新签塌方 93% 时衰减因子仍是 1.0，Q4 续费地板被平推。
 *
 * 修正后（同一锚点）：
 *     需求/月 = renewal_daily × 30 × (1 − r)          ≈ 198 万
 *     供给/月 = 新签单/日 × 30 × keep × r × ARPU_ren   ≈ 13 万（8 月）
 *     缺口 ≈ 185 万/月 —— 这才是 8 月那个窟窿。
 *
 * 参数缺失（老调用方 / 单测里的精简 model）时返回 1，即维持"不衰减"的旧行为，
 * 由 retention_source / pool_ratio_source 标注出来，不静默假装算过。
 *
 * ── 2026-09-04（cps-daily-v3）「测得为 0」≠「缺口径」──
 * 旧判据 `!(cnt > 0 && keep > 0 && arpuRen > 0) → 1` 把「近 14 天一单新签都没有」
 * 和「字段根本没传」混成一档，都当缺口径退化成不衰减。于是新签彻底停掉的渠道
 * （深圳指尖，近 14 天新签 0）续费地板被平推到季末，Q4 高估 1.8 倍——
 * 恰恰是最该衰减的那种池子被豁免了。现在：
 *   · newsign_count_daily == null（字段缺失）        → 1，source='missing'
 *   · newsign_count_daily 测得 ≤ 0（无供给）          → 0，source='monthly_units'（供给 0 与 keep/ARPU 无关）
 *   · keep / arpu_renewal 缺失（有新签但算不出供给）  → 1，source='missing'
 *   · 其余                                            → clamp(供给/需求, 0, 1)，source='monthly_units'
 * pool_supply_monthly 与 pool_inflow_ratio 出自同一个 poolRatioMeta，保证两者自洽。
 */
function poolRatioMeta(model, factor = 1) {
  const r = model.monthly_retention;
  const unavailable = { ratio: 1, need_monthly: null, supply_monthly: null, source: 'unavailable' };
  if (!(r != null && r > 0 && r < 1)) return unavailable;       // 留存不可判定 → 不衰减
  const needMonthly = Math.max(0, model.renewal_daily) * 30 * (1 - r);
  if (!(needMonthly > 0)) return { ...unavailable, need_monthly: needMonthly };
  const cnt = model.newsign_count_daily;
  const keep = model.keep;
  const arpuRen = model.arpu_renewal;
  if (cnt == null || !Number.isFinite(Number(cnt))) {
    return { ratio: 1, need_monthly: needMonthly, supply_monthly: null, source: 'missing' };
  }
  if (Number(cnt) <= 0) {
    // 测得的零：池子没有补水，按留存一路衰减。keep/ARPU 缺不缺都不影响「0 × 任何数 = 0」
    return { ratio: 0, need_monthly: needMonthly, supply_monthly: 0, source: 'monthly_units' };
  }
  if (keep != null && Number.isFinite(Number(keep)) && Number(keep) <= 0) {
    return { ratio: 0, need_monthly: needMonthly, supply_monthly: 0, source: 'monthly_units' };
  }
  if (!(keep > 0 && arpuRen > 0)) {
    return { ratio: 1, need_monthly: needMonthly, supply_monthly: null, source: 'missing' };
  }
  const supplyMonthly = Number(cnt) * 30 * Math.max(0, factor) * keep * r * arpuRen;
  return { ratio: clamp(supplyMonthly / needMonthly, 0, 1), need_monthly: needMonthly, supply_monthly: supplyMonthly, source: 'monthly_units' };
}
function poolInflowRatio(model, factor = 1) {
  return poolRatioMeta(model, factor).ratio;
}

/* ------------------- 逐日投影：基准 & 情景 ------------------- */
// 返回某日的 { baseline, scenario }（净实收）
// 情景只作用于"目标产品线那部分份额"：share=1 即作用于全部(默认)，share<1 即只动选中的产品线。
function projectDay(k, dateStr, model, scenario) {
  // 周内效应：按该日周几微调日流水(系数均值归一，周期合计近似不变)
  const wf = model.weekday_factors ? model.weekday_factors[parseDate(dateStr).getUTCDay()] : 1;
  // 新签：基准 = 截尾日均 + 阻尼趋势；阻尼累积 (1-φ^k)/(1-φ) 会饱和，防止爆炸。
  // 趋势贡献再封顶 ±35% 日均，避免把 7-14 天短期斜率过度外推成长期幻觉。
  const damped = (1 - DAMP ** k) / (1 - DAMP);
  // 用绝对值,保证 clamp 上下界正确(防新签日均为负时 [-cap,cap] 反转)
  const trendCap = Math.abs(0.35 * model.newsign_daily);
  const trendAdj = clamp(model.newsign_slope * damped, -trendCap, trendCap);
  const newsignBase = Math.max(0, (model.newsign_daily + trendAdj) * wf);
  // 续费不再是恒定地板：按数据推得的月留存率逐日衰减。
  // 机制上续费来自存量池，池子每月按留存率缩水；过去能稳住是因为每周有 1-2 万新签补水。
  // retention 为 null（数据不足以判定）时退化为不衰减，与旧行为一致，并在输出里标注来源为 unknown。
  const ret = model.monthly_retention;
  // 续费来自存量池：池_t = 池_{t-1}×日留存 + 新签补水。
  // 稳态池 = 当期新签流入 / (1 - 日留存)；当前池从今天的续费水平出发，按日留存
  // 指数收敛到该稳态。于是：
  //   · 新签维持 → 池收敛到与该新签量匹配的稳态，不会衰减到 0
  //   · 新签停止 → 稳态为 0，池按留存率一路萎缩
  // 这就是"新签停了对全年有多大影响"的真正传导路径。
  const renewalDecay = (inflowRatio) => {
    if (!(ret != null && ret > 0 && ret < 1)) return 1;   // 留存不可判定 → 不衰减（并已标注 unknown）
    const dailyRet = Math.pow(ret, 1 / 30);
    const steadyShare = Math.max(0, Math.min(1, inflowRatio));   // 相对当前池的稳态占比
    const decayed = Math.pow(dailyRet, k);
    return steadyShare + (1 - steadyShare) * decayed;
  };
  // 基准：新签维持当前水平。补水比按月算（见 poolInflowRatio 的量纲说明）。
  const baseInflowRatio = poolInflowRatio(model, 1);
  const renewalBase = model.renewal_daily * wf * renewalDecay(baseInflowRatio);

  const nShare = model.newsign_target_share ?? 1;   // 目标产品线占新签的份额
  const rShare = model.renewal_target_share ?? 1;   // 目标产品线占续费的份额

  // 当日有效新签因子：生效日起 = factor；若设定恢复，恢复日后回到 1
  let dayFactor = 1;
  if (dateStr >= scenario.effective_from) {
    dayFactor = scenario.new_sign_factor;
    if (scenario.recover_after_days != null && dateStr >= addDays(scenario.effective_from, scenario.recover_after_days)) {
      dayFactor = 1;
    }
  }
  // 因子只作用于目标份额：scenario = base × (1 - 目标份额 × (1-因子))
  const newsignScenario = newsignBase * (1 - nShare * (1 - dayFactor));

  // 情景续费：仅按目标产品线的新签份额缩放全池补水量（停投0份额产品不得拖垮全局续费池）
  const effectiveInflowFactor = 1 - nShare * (1 - dayFactor);
  const scenarioInflowRatio = poolInflowRatio(model, effectiveInflowFactor);
  const renewalScenarioBase = model.renewal_daily * wf * renewalDecay(scenarioInflowRatio);

  // 额外的手动续费衰减：作为压力测试叠加在上面（与新签无关，只作用于目标份额）
  let decayMul = 1;
  if (scenario.renewal_decay_monthly > 0 && dateStr >= scenario.effective_from) {
    decayMul = Math.max(0, 1 - scenario.renewal_decay_monthly * (k / 30));
  }
  const renewalScenario = renewalScenarioBase * (1 - rShare * (1 - decayMul));

  return {
    baseline: newsignBase + renewalBase,
    scenario: newsignScenario + renewalScenario,
    newsign_baseline: newsignBase,
    newsign_scenario: newsignScenario,
    renewal_baseline: renewalBase,
    renewal_scenario: renewalScenario,
  };
}

/* --------------------------- 置信度评级 --------------------------- */
function gradeConfidence({ actualShare, projectedDays, dataDays, r2 }) {
  if (dataDays < 21 || projectedDays > 150) return 'low';
  if (actualShare >= 0.7 && dataDays >= 30) return 'high';
  if (projectedDays > 100 || (r2 < 0.1 && actualShare < 0.3)) return 'low';
  return 'medium';
}

/**
 * 只保留截至末尾的「连续自然日」序列（审计 R4 P1-9）。
 * loadDailySeries 只返回有记录的日子——7 行可以横跨两个月。原实现把它们当连续 7 天：
 * `series.length < 7` 放行离散点、`dataDays = modelSeries.length` 虚报连续天数、
 * `.slice(-14)` 取的是 14 行而不是 14 天、斜率按行算却按自然日投影。
 * 从末尾向前遇到断日即截断，只让真正连续的那一段进入模型；不足 7 天按数据不足处理。
 */
function trailingContiguousDays(series) {
  if (!Array.isArray(series) || series.length <= 1) return Array.isArray(series) ? series : [];
  let start = series.length - 1;
  while (start > 0 && daysBetween(series[start - 1].date, series[start].date) === 1) start -= 1;
  return series.slice(start);
}

/* =============================== 主入口 =============================== */
async function getForecast(params = {}) {
  const filters = { channel_ids: params.channel_ids, product_ids: params.product_ids };

  // 锚点日：默认取该维度下最新有数据的日期，否则昨天。
  // "昨天"用本地日历(与看板/录入口径一致)，避免 UTC 在东八区 0-8 点把日期错移一天。
  const nowLocal = new Date();
  const yesterday = normalizeDate(new Date(nowLocal.getFullYear(), nowLocal.getMonth(), nowLocal.getDate() - 1));
  const latestRow = await CpsDailyMetric.findOne({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: buildWhere(filters, '1970-01-01', yesterday),
    attributes: [[fn('MAX', col('stat_date')), 'd']],
    raw: true,
  });
  const asOf = params.as_of ? String(params.as_of).slice(0, 10) : (normalizeDate(latestRow?.d) || yesterday);

  // 视界锚点（审计 R4 P1-7）：默认与数据锚点 asOf 同日；快照/跨期调用可显式传 horizon_as_of
  // （如快照日）。跨季/跨年时最新数据日可能还落在上一季/上一年，horizons 若按 asOf 生成，
  // 快照行会带着上一期间的 p50_quarter / p50_year 被记到今天的 snapshot_date 名下。
  // 模型输入（asOf、窗口、actualToDate）仍锚在真实数据日，只让「本季/本年度」按调用方日历期。
  const horizonAsOf = /^\d{4}-\d{2}-\d{2}$/.test(String(params.horizon_as_of || '').slice(0, 10))
    ? String(params.horizon_as_of).slice(0, 10)
    : asOf;

  const windowStart = addDays(asOf, -LOOKBACK_DAYS + 1);
  const series = trailingContiguousDays(await loadDailySeries(filters, windowStart, asOf));

  const scenario = normalizeScenario(params.scenario, asOf);

  // 数据不足：返回空壳，前端给"数据不足"提示而不是报错
  if (series.length < 7) {
    return {
      as_of: asOf,
      insufficient_data: true,
      data_days: series.length,
      message: '连续日数据不足（需≥7天），无法给出可信预测',
      scenario,
      horizons: [],
    };
  }

  // 剔除"整月汇总"等离群行（>3×中位数），避免污染日均/趋势；正常日数据下此步为空操作
  const med = median(series.map((r) => r.actual_amount));
  const modelSeries = med > 0 ? series.filter((r) => r.actual_amount <= med * 3 && r.actual_amount >= 0) : series;
  const dataDays = modelSeries.length;

  // 取尾部子窗口算基准（稳健截尾均值）。净额可能为负(退款>毛额的异常日)，
  // 基准只取非负值，避免异常退款日把日均地板拉低。
  const newsign_daily = trimmedMean(modelSeries.slice(-NEWSIGN_WINDOW).map((r) => Math.max(0, r.newsign_net)));
  const renewal_daily = trimmedMean(modelSeries.slice(-RENEWAL_WINDOW).map((r) => Math.max(0, r.renewal_net)));

  // 趋势：对新签净额拟合（续费当稳），阻尼后纳入投影
  const fit = linearFit(modelSeries.slice(-NEWSIGN_WINDOW).map((r) => r.newsign_net));
  const dailyVol = stdDev(modelSeries.slice(-NEWSIGN_WINDOW).map((r) => r.actual_amount));

  // 产品线拆分 + 情景目标份额（"停某条线"时因子只作用于该线的份额）
  const breakdown = await loadProductBreakdown(filters, windowStart, asOf);
  const totalNew = breakdown.reduce((s, p) => s + Math.max(0, p.newsign_daily), 0);
  const totalRen = breakdown.reduce((s, p) => s + Math.max(0, p.renewal_daily), 0);
  const targetIds = scenario.target_product_ids;
  const tgt = targetIds.length ? breakdown.filter((p) => targetIds.includes(p.product_id)) : breakdown;
  const tgtNew = tgt.reduce((s, p) => s + Math.max(0, p.newsign_daily), 0);
  const tgtRen = tgt.reduce((s, p) => s + Math.max(0, p.renewal_daily), 0);

  const retention = await require('./cpsRetentionModel').estimateRetention(filters, windowStart, asOf);

  // 池补水量纲修正所需的口径（2026-09-03 审计 S-1）：
  //   · 新签**单量**日均（不是金额）——一笔新签下个月只会带来 r × 续费ARPU 的续费额；
  //   · keep = 1 − 新签退款/新签（排退后才进续费池）；
  //   · 续费 ARPU = 续费毛额 / 续费单。
  const newsign_count_daily = trimmedMean(modelSeries.slice(-NEWSIGN_WINDOW).map((r) => Math.max(0, r.new_sign_count)));
  const nsSum = modelSeries.reduce((s, r) => s + r.new_sign_count, 0);
  const nrSum = modelSeries.reduce((s, r) => s + r.new_refund_count, 0);
  const keep = nsSum > 0 ? clamp(1 - nrSum / nsSum, 0, 1) : null;
  const renCntSum = modelSeries.reduce((s, r) => s + r.renewal_count, 0);
  const renAmtSum = modelSeries.reduce((s, r) => s + r.renewal_gross, 0);
  const arpu_renewal = renCntSum > 0 ? renAmtSum / renCntSum : null;

  const model = {
    monthly_retention: retention.monthly_retention,
    retention_source: retention.source,
    retention_detail: retention.detail,
    newsign_daily,
    newsign_count_daily,
    keep,
    arpu_renewal,
    renewal_daily,
    newsign_slope: fit.slope,
    r2: fit.r2,
    weekday_factors: weekdayFactors(modelSeries),
    newsign_target_share: totalNew > 0 ? clamp(tgtNew / totalNew, 0, 1) : (targetIds.length ? 0 : 1),
    renewal_target_share: totalRen > 0 ? clamp(tgtRen / totalRen, 0, 1) : (targetIds.length ? 0 : 1),
  };

  const horizonsDef = buildHorizons(horizonAsOf);

  // 各周期"已发生"实收：统计全部历史（含 1-4 月整月汇总），与模型窗口解耦
  const actualToDateList = await Promise.all(
    horizonsDef.map((h) => (h.start <= asOf ? sumActual(filters, h.start, asOf < h.end ? asOf : h.end) : Promise.resolve(0)))
  );

  const horizons = horizonsDef.map((h, idx) => {
    const actualToDate = actualToDateList[idx];

    // 预测部分：max(asOf+1, h.start) ~ h.end 逐日累加
    const projStart = h.start > asOf ? h.start : addDays(asOf, 1);
    let projectedDays = 0;
    let baselineProj = 0, scenarioProj = 0;
    let newsignBaseProj = 0, newsignScenProj = 0, renewalBaseProj = 0, renewalScenProj = 0;
    if (projStart <= h.end) {
      const total = daysBetween(projStart, h.end) + 1;
      for (let i = 0; i < total; i++) {
        const dateStr = addDays(projStart, i);
        const k = daysBetween(asOf, dateStr); // 距锚点的天数（用于趋势/衰减）
        const day = projectDay(k, dateStr, model, scenario);
        baselineProj += day.baseline;
        scenarioProj += day.scenario;
        newsignBaseProj += day.newsign_baseline;
        newsignScenProj += day.newsign_scenario;
        renewalBaseProj += day.renewal_baseline;
        renewalScenProj += day.renewal_scenario;
        projectedDays++;
      }
    }

    const p50Baseline = actualToDate + baselineProj;
    const p50Scenario = actualToDate + scenarioProj;
    // 区间：只对"预测部分"加不确定性，已发生部分不抖动。
    // 两部分叠加：①日噪声 Z·σ·√天数 ②系统性误差(趋势估偏)，按周期长度放宽，避免长周期假精确。
    const noise = Z_IQR * dailyVol * Math.sqrt(Math.max(projectedDays, 0));
    const systematic = baselineProj * clamp(0.02 * (projectedDays / 30), 0, 0.45);
    const band = noise + systematic;
    const actualShare = p50Baseline > 0 ? actualToDate / p50Baseline : 1;
    const confidence = gradeConfidence({ actualShare, projectedDays, dataDays, r2: fit.r2 });

    return {
      key: h.key,
      label: h.label,
      range: { start: h.start, end: h.end },
      projected_days: projectedDays,
      actual_to_date: round2(actualToDate),
      actual_share: Number(actualShare.toFixed(3)),
      confidence,
      baseline: {
        p25: round2(Math.max(0, p50Baseline - band)),
        p50: round2(p50Baseline),
        p75: round2(p50Baseline + band),
      },
      scenario: {
        p50: round2(p50Scenario),
        p25: round2(Math.max(0, p50Scenario - band)),
        p75: round2(p50Scenario + band),
      },
      delta: {
        amount: round2(p50Scenario - p50Baseline),
        pct: p50Baseline > 0 ? Number((((p50Scenario - p50Baseline) / p50Baseline) * 100).toFixed(2)) : null,
      },
      breakdown: {
        renewal_floor: round2(renewalBaseProj),
        renewal_floor_scenario: round2(renewalScenProj),
        newsign_baseline: round2(newsignBaseProj),
        newsign_scenario: round2(newsignScenProj),
      },
    };
  });

  const renewalShare = (newsign_daily + renewal_daily) > 0
    ? renewal_daily / (newsign_daily + renewal_daily) : 0;
  const poolMeta = poolRatioMeta(model, 1);

  const fullYearEnd = horizonsDef.find((h) => h.key === 'full_year').end;
  const series_weekly = buildWeeklySeries(modelSeries, asOf, fullYearEnd, model, scenario);

  // 产品线拆分输出（按净日均合计降序），供前端展示与选择"停某条线"
  const totalDaily = totalNew + totalRen;
  const product_breakdown = breakdown
    .map((p) => ({
      product_id: p.product_id,
      name: p.name,
      newsign_daily: round2(p.newsign_daily),
      renewal_daily: round2(p.renewal_daily),
      total_daily: round2(p.newsign_daily + p.renewal_daily),
      share_pct: totalDaily > 0 ? Number((((p.newsign_daily + p.renewal_daily) / totalDaily) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.total_daily - a.total_daily);

  return {
    as_of: asOf,
    insufficient_data: false,
    data_days: dataDays,
    window: { start: windowStart, end: asOf },
    scenario,
    model: {
      newsign_daily: round2(newsign_daily),
      renewal_daily: round2(renewal_daily),
      renewal_share_pct: Number((renewalShare * 100).toFixed(1)),
      daily_volatility: round2(dailyVol),
      trend_slope_per_day: round2(fit.slope),
      trend_r2: Number(fit.r2.toFixed(3)),
      newsign_target_share: Number(model.newsign_target_share.toFixed(3)),
      renewal_target_share: Number(model.renewal_target_share.toFixed(3)),
      monthly_retention: model.monthly_retention,
      retention_source: model.retention_source,
      retention_detail: model.retention_detail,
      // 池补水（按月口径）：让「新签补得上补不上续费池」这件事在接口层可核对，
      // 而不是埋在 projectDay 里靠人读代码（旧版恒为 1 就是这么躲过审阅的）。
      newsign_count_daily: round2(newsign_count_daily),
      keep: keep == null ? null : Number(keep.toFixed(4)),
      arpu_renewal: arpu_renewal == null ? null : round2(arpu_renewal),
      pool_need_monthly: round2(Math.max(0, renewal_daily) * 30 * (model.monthly_retention != null ? 1 - model.monthly_retention : 0)),
      // 三个字段出自同一个 poolRatioMeta（cps-daily-v3）：供给算不出来就是 null，不再用 0 冒充；
      // source 只在真算过时标 'monthly_units'，缺字段标 'missing'，留存不可判定标 'unavailable'。
      pool_supply_monthly: poolMeta.supply_monthly == null ? null : round2(poolMeta.supply_monthly),
      pool_inflow_ratio: Number(poolMeta.ratio.toFixed(4)),
      pool_ratio_source: poolMeta.source,
      // CPS 子版本：全局 MODEL_VERSION 归 forecastSnapshotService 管，CPS 改模型不该
      // 切断公司级 7 日对比。快照把整个 model 序列化进 horizons_json，这一行就随之落库。
      cps_model_version: CPS_MODEL_VERSION,
      cps_cohort_model_version: require('./cpsCohortForecastService').CPS_COHORT_MODEL_VERSION,
    },
    horizons,
    series_weekly,
    product_breakdown,
  };
}

module.exports = {
  getForecast,
  CPS_MODEL_VERSION,
  // 导出纯函数便于单测
  _internal: { trimmedMean, stdDev, linearFit, buildHorizons, projectDay, normalizeScenario, gradeConfidence, weekdayFactors, poolInflowRatio, poolRatioMeta, trailingContiguousDays },
};
