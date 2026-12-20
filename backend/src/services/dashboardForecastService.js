/**
 * 驾驶舱「经营预测」引擎（自然季度口径，区别于"往前3个月"）。
 *
 * 方法（v10，2026-10-12；严谨、可解释、对稀疏数据稳健）：
 *  1. 本季度收官 = 已录入实际 + 剩余期按「实际流速与先验的混合」补齐；先验 = 上季实际×收缩环比
 *     （目标权重 w 由离线回放选出），零实际按先验持有（待录入），详见 projectPoint。
 *  2. 环比基准 = 本年已完成自然季度的实际 QoQ 增速，按环比对数向 0 收缩；<3 对不复利。
 *  3. 下季度/本半年度/本年度 = 以收官为锚点、同一个先验公式逐季外推；已完成季度用实际（补录窗内按收官公式补齐）。
 *  4. 输出 P10/P25/P50/P75/P90 + 状态（已锁定/待录入/数据不足）+ 置信；区间与概率来自离线回放残差
 *     （forecastBacktestService），全年 σ 只累加未来季度。
 *  5. CPS 日流速只作「CPS 联动（参考）」，不覆盖任何 KPI 卡（2026-10 业务拍板：手工 KPI 为准）。
 *  6. 按部门分组(各部门 KPI = 该组产值)，给"分组产值预测"；公司 GMV = 白名单部门预测之和。
 *
 * 自定义影响因素(factors)：scenario(乐观/中性/保守)、global_growth(季度环比%)、
 *   season_factor(季节系数)、event_pct(事件加成%)、indicator_overrides(按指标增速%)。
 */
const { Kpi, Department } = require('../models');
const { getQuarterTimeProgress, getYearTimeProgress } = require('../utils/timeProgress');
const { isDeptInGmvTotal, DEPT_TOTAL_EXTRA_INDICATORS, DEPT_TOTAL_INCLUDED_DEPT_IDS } = require('../utils/gmvComposition');
const cpsForecastService = require('./cpsForecastService');
const { formatDateInTimeZone } = require('../utils/businessDate');

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];
const SCENARIO_BIAS = { optimistic: 10, neutral: 0, conservative: -10 };

// ── 本季收官（v7）的四个常数，改动任意一个都必须 bump 快照 MODEL_VERSION ──
// PACE_PRIOR：流速权重的先验强度，单位是「季度」。λ = qObs/(qObs+PACE_PRIOR)，
//   季初观测短 → 偏目标节奏；季末观测长 → 偏实际流速。0.25 ≈ 「先给目标一个季度四分之一的底子」。
const PACE_PRIOR = 0.25;
// MIN_OBS_PROGRESS：季度极早期地板。a/q 在头几天会把偶发值放大几十倍，进度不低于 5%。
const MIN_OBS_PROGRESS = 0.05;
// ── v8（2026-09-04）两道流速防爆护栏。5% 地板挡不住「季初集中录入后长期不更新」：
//   Q3 实际 1806、as_of=7/3 → qObs 被地板压到 5%，pace=36120（16 倍目标），
//   λ=0.167 仍把 closeQ 顶到 9279（目标 4.2 倍）。地板本身就是放大器。
// PACE_CAP_MULTIPLE：pace 夹到 ≤ 3×本季目标，但**只在观测窗不足半季时**生效。
//   这条护栏针对的是分母失真：as_of 停在季初（qObs 5%~20%）时 pace=a/qObs 会把一笔集中
//   录入放大成 4~20 倍的「流速」。而当 qObs 已过半，pace 是拿半个季度的真实时间量出来的——
//   此时再夹，受伤的恰好是真正跑在前面的指标：运营组 Q3 达成 292%、qObs≈0.67，
//   pace 4.3×目标被夹成 3× 后收官从 956 掉到 886，系统对做得最好的那条线反而更悲观。
const PACE_CAP_MULTIPLE = 3;
const PACE_CAP_MAX_OBS = 0.5;   // qObs ≥ 半季 → 流速可信，不夹
// EARLY_OBS_PROGRESS：观测进度不足 15% 时 λ 直接置 0，只用目标节奏——两周以内的
//   「流速」是噪声，先验强度 PACE_PRIOR 给的 λ=qObs/(qObs+0.25) 在 5% 时仍有 0.17，不够。
const EARLY_OBS_PROGRESS = 0.15;
// 观测点不设「冻结上限」（2026-09-03 复审 H2）：曾有 14 天上限，之后观测点每天前推——
// pace = a/qObs 逐日缩水，p50 掉得比旧式还陡（实跑 −40～−50/天），DROP/WIDEN 假告警整批回来。
// 长期不录的风险改由 stale_days / confidence=low 明示，而不是让数字偷偷往下走。
// ZERO_ACTUAL_PROGRESS：过了这个时间进度还是 0 实际 → 判「数据不足」，不给乐观 p50、不参与告警。
const ZERO_ACTUAL_PROGRESS = 0.25;
// NARROW_MIN_SAMPLES：回测校准允许**收窄**区间所需的最少样本（放宽不设门槛，宁可保守）。
const NARROW_MIN_SAMPLES = 8;
// STALE_LOW_CONF_DAYS：数据陈旧到这个天数，本季置信直接降到 low（外推的成分已超过观测）。
const STALE_LOW_CONF_DAYS = 10;

// 指标方向：lower_better = 越低越好(如客诉率)。达成概率/缺口按方向计算,
// 缺口恒为"预计不利量"(正向=缺多少,反向=预计超标多少),>0 都是坏消息。
// 方向表唯一出处在 utils/indicatorDirection（周报预警/KPI 状态同用），此处只转发。
const { INDICATOR_DIRECTIONS, directionOf } = require('../utils/indicatorDirection');
// 金额类(产值)指标，用于分组产值预测。只取部门级汇总指标，不含 GMV 拆分行(私域/学习会员等)，避免与「GMV」汇总行重复计入分组产值
// 参与「分组产值」预测的金额指标。只放彼此不重叠的口径：
//  - 'GMV'：白名单部门 GMV 汇总行（拓展组 + 私域组，均为手工录入）
//  - '学习会员GMV'：独立业务线，不并入任何部门 GMV 汇总行，故可与 'GMV' 并列而不重复计入
// 切勿加入已被并进某部门 GMV 的拆分行（如 CPS GMV / 私域（语培）GMV），否则分组产值会重复计算。
const MONEY_INDICATORS = ['GMV', '净利润', '学习会员GMV'];

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function round2(v) { return Number((Number(v) || 0).toFixed(2)); }
function num(v) { return Number(v) || 0; }

function currentQuarterOf(date) {
  const m = date.getMonth();
  return m < 3 ? 'Q1' : m < 6 ? 'Q2' : m < 9 ? 'Q3' : 'Q4';
}

function normalizeFactors(f = {}) {
  const scenario = ['optimistic', 'neutral', 'conservative'].includes(f.scenario) ? f.scenario : 'neutral';
  const overrides = {};
  if (f.indicator_overrides && typeof f.indicator_overrides === 'object') {
    for (const [k, v] of Object.entries(f.indicator_overrides)) {
      const n = Number(v);
      if (Number.isFinite(n)) overrides[k] = clamp(n, -100, 200);
    }
  }
  return {
    scenario,
    // 注意 Number(null) === 0：前端"未调整"时会显式传 null，若不先排除，会被当成"增速 0%"
    // 而不是"沿用历史环比"——这就是预测页首屏一直比主控台速览乐观的原因。
    global_growth: (f.global_growth === null || f.global_growth === undefined || f.global_growth === '')
      ? null
      : (Number.isFinite(Number(f.global_growth)) ? clamp(Number(f.global_growth), -100, 200) : null),
    season_factor: (f.season_factor === null || f.season_factor === undefined || f.season_factor === '')
      ? 1
      : (Number.isFinite(Number(f.season_factor)) ? clamp(Number(f.season_factor), 0.2, 3) : 1),
    event_pct: Number.isFinite(Number(f.event_pct)) ? clamp(Number(f.event_pct), -100, 200) : 0,
    indicator_overrides: overrides,
  };
}

/**
 * 上年同季实际推导季节系数（均值归一，clamp 0.5~2）。
 * 需上年至少 3 个季度有实际值，否则返回 null（回退无季节模式）。
 */
function seasonalRatios(prevPerQ) {
  if (!prevPerQ) return null;
  const vals = QUARTERS.map((q) => num(prevPerQ[q]?.actual));
  const have = vals.filter((v) => v > 0);
  if (have.length < 3) return null;
  const avg = have.reduce((s, v) => s + v, 0) / have.length;
  if (!(avg > 0)) return null;
  const ratios = {};
  QUARTERS.forEach((q, i) => { ratios[q] = vals[i] > 0 ? clamp(vals[i] / avg, 0.5, 2) : 1; });
  return ratios;
}

function historicalQoQ(perQ, completedQs, seas = null) {
  return historicalQoQStats(perQ, completedQs, seas).pct;
}

/** 历史环比 + 可用的相邻季度对数（v10：对数越少收缩越狠、<3 对不复利） */
function historicalQoQStats(perQ, completedQs, seas = null) {
  // 只取"相邻季度"配对求环比：中间缺数的季度(如 Q2 无值)不允许把 Q1→Q3 当作一个环比。
  // 启用季节系数时先去季节化(actual/seas[q])再求环比，避免季节效应被环比和季节系数双重计入。
  const de = (q, v) => (seas ? v / (seas[q] || 1) : v);
  const rates = [];
  for (let i = 1; i < completedQs.length; i++) {
    const prevIdx = QUARTERS.indexOf(completedQs[i - 1]);
    const curIdx = QUARTERS.indexOf(completedQs[i]);
    if (curIdx - prevIdx !== 1) continue;
    const prev = de(completedQs[i - 1], num(perQ[completedQs[i - 1]]?.actual));
    const cur = de(completedQs[i], num(perQ[completedQs[i]]?.actual));
    if (prev > 0 && cur > 0) rates.push((cur - prev) / prev);
  }
  if (!rates.length) return { pct: 0, pairs: 0 };
  const avg = rates.reduce((s, r) => s + r, 0) / rates.length;
  return { pct: clamp(avg * 100, -50, 100), pairs: rates.length };
}

function gradeConf(actualShare, projectedQuarters) {
  if (actualShare >= 0.85) return 'high';
  if (projectedQuarters >= 3 || actualShare < 0.2) return 'low';
  return 'medium';
}

const CONF_RANK = { high: 2, medium: 1, low: 0 };
/** 置信只降不升（数据陈旧/数据不足时把结论往保守方向压） */
function capConf(level, ceiling) {
  return (CONF_RANK[level] ?? 0) <= (CONF_RANK[ceiling] ?? 0) ? level : ceiling;
}

/** 自然季度天数（Q1 90/91、Q2 91、Q3/Q4 92）；把「进度差」换算成天数用 */
function quarterDays(quarter, year) {
  const i = QUARTERS.indexOf(quarter);
  if (i < 0) return 92;
  return Math.round((new Date(year, i * 3 + 3, 1) - new Date(year, i * 3, 1)) / 86400000);
}

/** 'YYYY-MM-DD' → 该日**结束时**的季度时间进度(0~1)；当天录入覆盖到当天为止 */
function quarterProgressAt(dateStr, quarter, year) {
  if (!dateStr) return null;
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return null;
  return getQuarterTimeProgress(quarter, year, new Date(y, m - 1, d, 23, 59, 59)) / 100;
}

/* ══════════════════════════════════════════════════════════════════════════
 * v10（2026-10-12）预测引擎：先验 + 流速 + 经验区间
 * ──────────────────────────────────────────────────────────────────────────
 * 修的是 2026-10 审计里四条「数字本身在误导」的问题：
 *  ① 季初回声：λ=0 时 closeQ ≈ 目标，所有指标季初概率都是 49.09%。
 *     → 先验 prior = w·目标 + (1−w)·上季实际×(1+收缩环比)，w 由离线回放选出（PRIOR_TARGET_WEIGHT）。
 *  ② 零实际逐日下滑：旧式 (1−q)·t 每天掉 t/92（国庆 7 天 −21.9/天，10/5 净利润假告警）。
 *     → 零实际按先验原样持有，标「待录入」，不随日历衰减。
 *  ③ 季度切换断崖：9/30 的「下季度」与 10/1 的「本季度」是两套公式（运营组 2043→119）。
 *     → 下季度 = 同一个先验公式（锚点换成本季收官），切换当天两边数值一致。
 *       环比按 g·n/(n+4) 向 0 收缩；可用环比对 <3 时不做复利外推。
 *  ④ 全年概率把已发生的实际也当成不确定：YTD 119% 仍显示 97.4%。
 *     → σ_year = √Σσ_q²，只累加未来季度（已完结季度 σ=0）；累计型正向指标 YTD ≥ 目标 → 「已锁定」。
 * 区间与概率来自离线回放的残差 log(实际/p50)（forecastBacktestService），样本不足时回落经验常数。
 * ══════════════════════════════════════════════════════════════════════════ */

// PRIOR_TARGET_WEIGHT：先验里目标的权重 w。2026-10-12 用 Q2/Q3 逐日回放（audit_logs 还原当日输入）
//   在 w∈{0,0.25,0.5,0.75,1} 上比较本季 MAPE：主力序列（GMV/净利润/CPS GMV/学习会员/B端，含公司与部门）
//   依次 9.5 / 10.4 / 11.5 / 12.6 / 13.9%，全部「已有录入」样本 22.8 / 23.3 / 24.0 / 24.7 / 25.5%，
//   w=0 全面最优 —— 目前目标对季度结果几乎没有预测力（运营组 Q3 目标 120、实际 1051）。
//   回放每次都会把各 w 的结果落进 forecast_backtest_runs（prior_weight_sweep），数据变了先看那里再改。
//   改它必须 bump MODEL_VERSION。
const PRIOR_TARGET_WEIGHT = 0;
// 环比收缩：g_used = g_hist · n/(n+QOQ_SHRINK_K)，n = 可用的相邻季度环比对数
const QOQ_SHRINK_K = 4;
// 环比对少于这个数时不做复利外推（只外推一步，之后持平）
const MIN_QOQ_PAIRS_COMPOUND = 3;
// 季末补录窗：上季度的最后一次录入早于季末、且季度结束不超过这么多天 → 视为「补录未完」，
//   上季度按同一收官公式外推到季末，而不是把未补录的那几天当成零（Q3 9/30 2460 → 补录后 2620）。
const BACKFILL_WINDOW_DAYS = 10;
// 正态分位常数：50% 区间半宽 = 0.6745σ，80% 区间半宽 = 1.2816σ
const Z50 = 0.6745;
const Z80 = 1.2816;
// 回落区间（没有回放残差时）：未来季度 ±18%（与 v9 相同）
const FUTURE_FALLBACK_U = 0.18;
// 经验分布给出的概率不取 0/100：有限样本说明不了「必然」，必然只由「已锁定」表达
const PROB_FLOOR = 1;
const PROB_CEIL = 99;

const METHOD_LABELS = { target: '目标节奏', pace: '流速', prior: '先验混合', manual: '手工', actual: '实际' };

/** 累计型正向指标：实际只会往上累加（金额/单量/个数），YTD 过了目标即可锁定。比率类不算。 */
function isRatioLike(name, unit) {
  return /率|%|百分比/.test(`${name || ''}${unit || ''}`);
}
function isCumulative(name, unit) {
  if (directionOf(name) !== 'higher_better') return false;
  return !isRatioLike(name, unit);
}

/** 季度最后一天 'YYYY-MM-DD' */
function quarterEndStr(quarter, year) {
  const i = QUARTERS.indexOf(quarter);
  const d = new Date(Date.UTC(year, i * 3 + 3, 0));
  return d.toISOString().slice(0, 10);
}
function localDayStr(d) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
function dayDiff(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}
/** 距季末天数（今天 → 季末，含当天之后的剩余天数） */
function daysToQuarterEnd(quarter, year, now) {
  return Math.max(0, dayDiff(localDayStr(now), quarterEndStr(quarter, year)));
}
// 距季末分桶（与回放 / forecastAccuracyService 同一套）
function bucketOfDays(days) {
  if (days > 60) return 'far';
  if (days >= 30) return 'mid';
  return 'near';
}

// 标准正态 CDF（Abramowitz-Stegun 近似，误差 <7.5e-8）
function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-z * z / 2);
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}

// v9 及以前的达成概率（正态近似 σ = p50·u/0.674）。v10 只在没有残差、也没有 σ 的旧调用方保留。
// 方向感知：higher_better = P(X≥target)；lower_better(客诉率等) = P(X≤target)。
// gap 恒为"预计不利量"：正向 = target−p50(缺口)，反向 = p50−target(预计超标)；>0 都是坏消息。
function achieveProb(p50, u, target, direction = 'higher_better') {
  if (!(target > 0)) return null;
  const sigma = (p50 * u) / 0.674;
  const lower = direction === 'lower_better';
  let prob;
  if (sigma <= 0) prob = (lower ? p50 <= target : p50 >= target) ? 1 : 0;
  else {
    const z = (p50 - target) / sigma;
    prob = lower ? normCdf(-z) : normCdf(z);
  }
  return {
    prob_pct: round2(clamp(prob, 0, 1) * 100),
    gap: round2(lower ? p50 - target : target - p50),
  };
}

/**
 * 经验残差下的季度达成概率。
 * 残差 r = log(实际/p50) 按「对称」处理：P(r ≥ x) = ½·S(x)（x≥0），1−½·S(−x)（x<0），
 * S(y) = P(|r| ≥ y)，|r| 用回放的标准化残差 z = |r|/h50 乘以本指标的 h50 还原（逐指标收缩后的宽度）。
 * 样本不足（zs 为空）时回落对数正态：σ_log = h50/0.6745。
 */
function survivalAbs(y, h50, zs) {
  if (!(y > 0)) return 1;
  if (!Array.isArray(zs) || zs.length < 2 || !(h50 > 0)) return null;
  const u = y / h50;                       // 标准化阈值
  const n = zs.length;
  if (u <= zs[0]) return 1 - (u / zs[0]) * (1 / (n + 1));
  if (u >= zs[n - 1]) return 1 / (n + 1) * Math.exp(-(u - zs[n - 1]) / Math.max(zs[n - 1] * 0.25, 1e-6));
  // 线性插值的经验生存函数（rank/(n+1) 平滑，避免 0/1）
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (zs[mid] <= u) lo = mid; else hi = mid; }
  const frac = (u - zs[lo]) / Math.max(zs[hi] - zs[lo], 1e-9);
  const rank = lo + 1 + frac;              // 1..n
  return 1 - rank / (n + 1);
}

function quarterProbability(p50, target, width, direction = 'higher_better') {
  if (!(target > 0)) return null;
  const lower = direction === 'lower_better';
  const gap = round2(lower ? p50 - target : target - p50);
  if (!(p50 > 0)) return { prob_pct: lower ? 100 : 0, gap, prob_method: 'degenerate' };
  const x = Math.log(target / p50);         // 达标所需的对数偏离
  let pHigher;                               // P(实际 ≥ 目标)
  let method = 'empirical';
  const s = survivalAbs(Math.abs(x), width.h50, width.zs);
  if (s == null) {
    method = 'lognormal';
    const sigma = Math.max(width.h50, 1e-6) / Z50;
    pHigher = 1 - normCdf(x / sigma);
  } else {
    pHigher = x >= 0 ? 0.5 * s : 1 - 0.5 * s;
  }
  const prob = lower ? 1 - pHigher : pHigher;
  return { prob_pct: round2(clamp(prob * 100, PROB_FLOOR, PROB_CEIL)), gap, prob_method: method };
}

/** 线性尺度下的正态达成概率（全年 / 半年：多个季度的和，按 CLT 近似正态） */
function sumProbability(p50, sigma, target, direction = 'higher_better') {
  if (!(target > 0)) return null;
  const lower = direction === 'lower_better';
  const gap = round2(lower ? p50 - target : target - p50);
  let prob;
  if (!(sigma > 0)) prob = (lower ? p50 <= target : p50 >= target) ? 1 : 0;
  else {
    const z = (p50 - target) / sigma;
    prob = lower ? normCdf(-z) : normCdf(z);
    prob = clamp(prob, PROB_FLOOR / 100, PROB_CEIL / 100);
  }
  return { prob_pct: round2(prob * 100), gap, prob_method: 'normal_sum' };
}

/**
 * 区间宽度（对数半宽 h50 / h80）。
 * resid：forecastBacktestService 给出的本序列残差模型（已按样本量向全体收缩）；
 *   { cq: {far,mid,near:{h50,h80,n}}, next:{h50,h80,n}, zs:[标准化|r|升序] }
 * 没有对应桶 → 回落经验常数（v9 的带宽公式），source 标 fallback。
 */
function currentQuarterWidth(resid, bucket, fallbackU, staleDays) {
  const b = resid && resid.cq && resid.cq[bucket];
  let h50; let h80; let source;
  if (b && b.h50 > 0) {
    h50 = b.h50; h80 = b.h80 > h50 ? b.h80 : h50 * (Z80 / Z50); source = 'empirical';
    // 回放已经包含「常态的录入间隔」；明显陈旧（≥10 天）的这一份额外加宽
    if ((staleDays || 0) >= STALE_LOW_CONF_DAYS) { const add = Math.min(staleDays, 30) / 92 * 0.3; h50 += add; h80 += add * (Z80 / Z50); }
  } else {
    h50 = Math.log(1 + fallbackU); h80 = h50 * (Z80 / Z50); source = 'fallback';
  }
  return { h50: Math.max(h50, 0.01), h80: Math.max(h80, 0.015), zs: source === 'empirical' ? (resid.zs || null) : null, source };
}
function futureWidth(resid, steps) {
  const b = resid && resid.next;
  const scale = Math.sqrt(Math.max(1, steps));
  if (b && b.h50 > 0) {
    const h80 = b.h80 > b.h50 ? b.h80 : b.h50 * (Z80 / Z50);
    return { h50: b.h50 * scale, h80: h80 * scale, zs: null, source: 'empirical' };
  }
  const h50 = Math.log(1 + FUTURE_FALLBACK_U) * scale;
  return { h50, h80: h50 * (Z80 / Z50), zs: null, source: 'fallback' };
}

/**
 * 本季收官公式（v7 结构不变，目标节奏换成先验）：
 *   closeQ = a + (1 − qObs) · [ λ·pace + (1−λ)·prior ]
 * pace = a/qObs（观测窗不足半季且 >3×基准时夹住）；λ = qObs/(qObs+PACE_PRIOR)，qObs<15% 时 λ=0。
 */
function closeFormula(a, t, prior, qObs) {
  const pace = a / qObs;
  const capBase = t > 0 ? t : prior;
  const paceCapped = capBase > 0 && qObs < PACE_CAP_MAX_OBS && pace > PACE_CAP_MULTIPLE * capBase;
  const paceUsed = paceCapped ? PACE_CAP_MULTIPLE * capBase : pace;
  const paceWeight = qObs < EARLY_OBS_PROGRESS ? 0 : qObs / (qObs + PACE_PRIOR);
  const closeQ = a + Math.max(0, 1 - qObs) * (paceWeight * paceUsed + (1 - paceWeight) * prior);
  return { closeQ, pace, paceWeight, paceCapped };
}

/**
 * 第一段：点预测（只算 p50 路径与状态，不涉及区间）。公司级 GMV 的自下而上合成就在这一层做加法。
 */
function projectPoint(name, perQ, ctx) {
  const { now, year, cq, cqIdx, qProgress, factors, prevPerQ } = ctx;
  const w = ctx.priorWeight != null ? clamp(Number(ctx.priorWeight), 0, 1) : PRIOR_TARGET_WEIGHT;
  const direction = directionOf(name);
  const seas = seasonalRatios(prevPerQ);
  const seasRel = (q, anchor) => (seas ? clamp((seas[q] || 1) / (seas[anchor] || 1), 0.5, 2) : 1);
  const ended = (q) => getQuarterTimeProgress(q, year, now) >= 100;
  const completedQs = QUARTERS.filter((q) => ended(q) && (num(perQ[q]?.target) > 0 || num(perQ[q]?.actual) > 0));
  const todayStr = localDayStr(now);

  // ── 季末补录：上季最后一次录入早于季末、季度刚结束不久 → 未补录的那几天是「未知」不是「零」
  const pq = cqIdx > 0 ? QUARTERS[cqIdx - 1] : null;
  let backfillQ = null;
  if (pq && ended(pq) && qProgress < 1) {
    const asOf = perQ[pq]?.as_of || null;
    const endStr = quarterEndStr(pq, year);
    if (asOf && asOf < endStr && num(perQ[pq]?.actual) > 0 && dayDiff(endStr, todayStr) <= BACKFILL_WINDOW_DAYS) backfillQ = pq;
  }
  // v11（2026-10 H5）：Q1 的「上季」是上年 Q4，同样可能补录未完（1 月上旬还没录 12 月最后几天）。
  // v10 这里直接取上年 Q4 原始实际，Q1 先验因此系统性偏低；现在走与本年同一套季末补录外推。
  const prevQ4 = prevPerQ && prevPerQ.Q4 ? prevPerQ.Q4 : null;
  let prevYearBackfill = false;
  if (cqIdx === 0 && prevQ4 && qProgress < 1) {
    const asOf = prevQ4.as_of || null;
    const endStr = quarterEndStr('Q4', year - 1);
    if (asOf && asOf < endStr && num(prevQ4.actual) > 0 && dayDiff(endStr, todayStr) <= BACKFILL_WINDOW_DAYS) prevYearBackfill = true;
  }

  // ── 环比：补录未完的季度不参与（它的实际还不完整）；向 0 收缩
  const stats = historicalQoQStats(perQ, completedQs.filter((q) => q !== backfillQ), seas);
  const histG = stats.pct;
  const pairs = stats.pairs;
  const shrunkHistPct = pairs > 0 ? histG * pairs / (pairs + QOQ_SHRINK_K) : 0;
  const userGrowth = factors.global_growth != null;
  const override = factors.indicator_overrides[name] || 0;
  const baseGrowthPct = (userGrowth ? factors.global_growth : shrunkHistPct) + override + factors.event_pct + SCENARIO_BIAS[factors.scenario];
  const gFrac = baseGrowthPct / 100;
  const neutralG = shrunkHistPct / 100;    // 本季先验只用（收缩后的）历史环比，不吃情景/事件因子：本季收官与因子无关
  const compound = pairs >= MIN_QOQ_PAIRS_COMPOUND || userGrowth;
  const expo = (k) => (compound ? k : Math.min(k, 1));
  const manualFactors = userGrowth || !!override || !!factors.event_pct || factors.scenario !== 'neutral'
    || factors.season_factor !== 1;

  // 先验混合：有目标且有外推 → w·目标 + (1−w)·外推；只有其一就用其一
  const blend = (target, ext) => {
    if (target > 0 && ext > 0) return { value: w * target + (1 - w) * ext, method: w >= 1 ? 'target' : 'prior' };
    if (ext > 0) return { value: ext, method: 'prior' };
    if (target > 0) return { value: target, method: 'target' };
    return { value: 0, method: 'target' };
  };

  // 先验锚点 = 该季之前最近一个「实际 > 0」的已完结季度（中间空季跳过：没有行 ≠ 业务归零）；
  // 本年都没有就看上年 Q4。返回 {q, value, steps}，steps 为锚点到目标季的季数。
  // 目标季本身连一行都没有时只认紧挨着的上一季：隔季的旧数（如指标已转到别的部门）不能变出一个「待录入」的幽灵预测。
  const anchorBefore = (idx, valueOf) => {
    const maxSteps = perQ[QUARTERS[idx]] ? 4 : 1;
    for (let i = idx - 1; i >= 0 && idx - i <= maxSteps; i--) {
      const v = valueOf(QUARTERS[i]);
      if (v > 0) return { q: QUARTERS[i], value: v, steps: idx - i };
    }
    const prevQ4Value = backfill && backfill.prev_year ? backfill.projected : num(prevPerQ?.Q4?.actual);
    if (idx + 1 <= maxSteps && prevQ4Value > 0) return { q: 'Q4', value: prevQ4Value, steps: idx + 1 };
    return null;
  };
  const extFrom = (anc, q) => (anc ? anc.value * Math.pow(1 + neutralG, expo(anc.steps)) * seasRel(q, anc.q) : 0);

  // 上季的「有效实际」：补录未完 → 按同一收官公式外推到季末
  let backfill = null;
  if (backfillQ) {
    const pqIdx = QUARTERS.indexOf(backfillQ);
    const priorPQ = blend(num(perQ[backfillQ]?.target), extFrom(anchorBefore(pqIdx, (q) => num(perQ[q]?.actual)), backfillQ));
    const recorded = num(perQ[backfillQ].actual);
    const qObsPQ = clamp(quarterProgressAt(perQ[backfillQ].as_of, backfillQ, year) ?? 1, MIN_OBS_PROGRESS, 1);
    const f = closeFormula(recorded, num(perQ[backfillQ]?.target), priorPQ.value, qObsPQ);
    backfill = {
      quarter: backfillQ, as_of: perQ[backfillQ].as_of, recorded: round2(recorded),
      projected: round2(Math.max(recorded, f.closeQ)), observed_progress_pct: round2(qObsPQ * 100),
      window_days: BACKFILL_WINDOW_DAYS,
    };
  } else if (prevYearBackfill) {
    // 上年 Q4 的先验：上年内最近一个有实际的季度外推（与本年补录同一个 blend / closeFormula）
    let anc = null;
    for (let i = 2; i >= 0; i--) {
      const v = num(prevPerQ[QUARTERS[i]]?.actual);
      if (v > 0) { anc = { q: QUARTERS[i], value: v, steps: 3 - i }; break; }
    }
    const priorPQ = blend(num(prevQ4.target), extFrom(anc, 'Q4'));
    const recorded = num(prevQ4.actual);
    const qObsPQ = clamp(quarterProgressAt(prevQ4.as_of, 'Q4', year - 1) ?? 1, MIN_OBS_PROGRESS, 1);
    const f = closeFormula(recorded, num(prevQ4.target), priorPQ.value, qObsPQ);
    backfill = {
      quarter: 'Q4', year: year - 1, prev_year: true, as_of: prevQ4.as_of, recorded: round2(recorded),
      projected: round2(Math.max(recorded, f.closeQ)), observed_progress_pct: round2(qObsPQ * 100),
      window_days: BACKFILL_WINDOW_DAYS,
    };
  }
  // 上年 Q4 的补录只影响 Q1 的先验锚点；本年各季仍按本年录入值
  const effActual = (q) => (backfill && !backfill.prev_year && q === backfill.quarter ? backfill.projected : num(perQ[q]?.actual));

  // ── 本季先验的锚点：最近一个有实际的季度（补录中的上季用外推值；Q1 取上年 Q4）
  const anchor = anchorBefore(cqIdx, effActual);
  const anchorQ = anchor ? anchor.q : null;
  const anchorVal = anchor ? anchor.value : 0;
  const cqData = perQ[cq] || { target: 0, actual: 0 };
  const t = num(cqData.target), a = num(cqData.actual);
  const prior0 = blend(t, extFrom(anchor, cq));

  // ── 观测口径（v7）
  const asOfDate = cqData.as_of || null;
  const qAsOf = quarterProgressAt(asOfDate, cq, year);
  const qToday = Math.max(
    getQuarterTimeProgress(cq, year, new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59)) / 100,
    MIN_OBS_PROGRESS,
  );
  const quarterOver = qProgress >= 1;
  const qObs = quarterOver ? 1 : clamp(qAsOf != null ? qAsOf : qProgress, MIN_OBS_PROGRESS, qToday);
  const staleDays = (quarterOver || qAsOf == null) ? null
    : Math.max(0, Math.round((qProgress - qAsOf) * quarterDays(cq, year)));

  let closeQ; let pace = null; let paceWeight = null; let paceCapped = false; let insufficient = false;
  let state = 'normal'; let method;
  if (quarterOver) {
    closeQ = a; method = 'actual';
  } else if (a <= 0) {
    // 零实际：按先验原样持有，不随日历衰减；季度过 25% 仍为零 → insufficient（不参与告警）
    closeQ = prior0.value;
    state = 'pending_entry';
    method = prior0.method;
    insufficient = qProgress >= ZERO_ACTUAL_PROGRESS;
  } else if (isRatioLike(name, ctx.unit)) {
    // 比率类（客诉率等）不是累计量：「已录入 + 剩余时间×流速」会把 3% 的客诉率预测成 6.4%。
    // 收官 = 最新观测水平与先验水平的加权（观测越久越信观测），不做累加。
    paceWeight = qObs / (qObs + PACE_PRIOR);
    closeQ = prior0.value > 0 ? paceWeight * a + (1 - paceWeight) * prior0.value : a;
    method = 'pace';
    if (qObs < EARLY_OBS_PROGRESS) state = 'insufficient';
  } else {
    const f = closeFormula(a, t, prior0.value, qObs);
    ({ closeQ, pace, paceWeight, paceCapped } = f);
    method = paceWeight > 0 ? 'pace' : prior0.method;
    if (paceWeight === 0) state = 'insufficient';
  }
  const cumulative = isCumulative(name, ctx.unit);
  if (!quarterOver && cumulative && t > 0 && a >= t) state = 'locked';

  // ── 各季度 p50：已完结用实际（补录中的用外推），本季用收官，未来季度用同一个先验公式（锚点 = 本季收官）
  const projByQ = {};
  QUARTERS.forEach((q, idx) => {
    if (ended(q)) { projByQ[q] = effActual(q); return; }
    if (q === cq) { projByQ[q] = closeQ; return; }
    const steps = idx - cqIdx;
    if (steps <= 0) { projByQ[q] = 0; return; }
    const ext = closeQ > 0 ? closeQ * Math.pow(1 + gFrac, expo(steps)) * seasRel(q, cq) * factors.season_factor : 0;
    projByQ[q] = blend(num(perQ[q]?.target), ext).value;
  });
  let nextQ;
  if (cqIdx < 3) nextQ = projByQ[QUARTERS[cqIdx + 1]];
  else nextQ = blend(0, closeQ > 0 ? closeQ * (1 + gFrac) * seasRel('Q1', cq) * factors.season_factor : 0).value; // 跨年 Q1：无目标

  return {
    name, direction, cumulative, w, seas, seasRel, completedQs, histG, pairs, shrunkHistPct, baseGrowthPct, gFrac,
    compound, expo, manualFactors, t, a, asOfDate, qObs, staleDays, quarterOver, pace, paceWeight, paceCapped,
    insufficient, state, method, closeQ, prior0, anchorQ, anchorVal, projByQ, nextQ, backfill, blend,
    prevQ4Actual: num(prevQ4?.actual),
  };
}

/**
 * 公司级 GMV 的自下而上合成（P2-10）：公司 = 拓展组 + 运营组，p50 逐项相加，
 * 不再让「两部门行先相加再算一次流速」与「部门各自的预测之和」各说各话。
 * 状态/观测口径沿用公司级聚合那一份（展示用），数值全部来自部门之和。
 */
function composePoints(base, parts) {
  if (!parts || !parts.length) return base;
  const sum = (f) => parts.reduce((s, p) => s + num(f(p)), 0);
  const projByQ = Object.fromEntries(QUARTERS.map((q) => [q, sum((p) => p.projByQ[q])]));
  const withBackfill = parts.filter((p) => p.backfill);
  // v11 修正：v10 这里展开的是整个部门点预测（`...withBackfill[0]`、`.quarter` 恒为 undefined），
  // 公司 GMV 的 basis.backfill 因此是一坨点预测字段、projected=0，补录季的 σ 也没算上。改为展开补录对象本身。
  const first = withBackfill.length ? withBackfill[0].backfill : null;
  // 上年 Q4 补录（v11）：合成值来自各部门的补录外推 / 上年 Q4 实际之和，不能取本年 Q4 的预测
  const backfill = !first ? null : first.prev_year ? {
    ...first,
    recorded: round2(parts.reduce((s, p) => s + (p.backfill ? p.backfill.recorded : num(p.prevQ4Actual)), 0)),
    projected: round2(parts.reduce((s, p) => s + (p.backfill ? p.backfill.projected : num(p.prevQ4Actual)), 0)),
    as_of: withBackfill.map((p) => p.backfill.as_of).sort()[0],
  } : {
    ...first,
    recorded: round2(parts.reduce((s, p) => s + (p.backfill ? p.backfill.recorded : num(p.projByQ[first.quarter])), 0)),
    projected: round2(projByQ[first.quarter]),
    as_of: withBackfill.map((p) => p.backfill.as_of).sort()[0],
  };
  return {
    ...base,
    closeQ: sum((p) => p.closeQ),
    nextQ: sum((p) => p.nextQ),
    prior0: { ...base.prior0, value: sum((p) => p.prior0.value) },
    projByQ,
    backfill,
    composite: parts.map((p) => ({ key: p.compositeKey, close: round2(p.closeQ), year: round2(QUARTERS.reduce((s, q) => s + num(p.projByQ[q]), 0)) })),
  };
}

// 核心：把某指标的 perQ(每季 {target,actual,as_of}) 投影成 4 周期 + basis（v10：点预测 + 区间/概率两段）。
// ctx.prevPerQ（上年同指标同范围的 perQ）存在且够 3 季时启用自动季节系数；ctx.resid 为回放残差模型。
function projectIndicator(name, unit, perQ, ctx) {
  const pt = ctx.point || projectPoint(name, perQ, { ...ctx, unit });
  return finalizeProjection(name, unit, perQ, pt, ctx);
}

function finalizeProjection(name, unit, perQ, pt, ctx) {
  const { now, year, cq, cqIdx, qProgress, factors } = ctx;
  const { direction, cumulative, t, a, closeQ, projByQ, nextQ, staleDays, state, insufficient } = pt;
  const ended = (q) => getQuarterTimeProgress(q, year, now) >= 100;
  const resid = ctx.resid || null;
  const daysLeft = daysToQuarterEnd(cq, year, now);
  const bucket = bucketOfDays(daysLeft);
  // v9 的本季回落带宽：剩余时间越多越宽 + 外推期（数据越陈旧越宽）
  const cqUnc = clamp((1 - qProgress) * 0.25 + Math.min(staleDays || 0, 30) / 92 * 0.3, 0.02, 0.35);
  const wCq = currentQuarterWidth(resid, state === 'pending_entry' ? 'far' : bucket, cqUnc, staleDays);
  const wNext = futureWidth(resid, 1);

  // 每季绝对 σ（线性尺度）：已完结 0；补录中 = 外推增量的一半；本季/未来按对数半宽换算
  const sigQ = {};
  const widthQ = {};
  QUARTERS.forEach((q, idx) => {
    if (ended(q)) {
      sigQ[q] = pt.backfill && !pt.backfill.prev_year && q === pt.backfill.quarter ? Math.max(0, pt.backfill.projected - pt.backfill.recorded) * 0.5 : 0;
      widthQ[q] = null;
      return;
    }
    const w = q === cq ? wCq : futureWidth(resid, idx - cqIdx);
    widthQ[q] = w;
    sigQ[q] = num(projByQ[q]) * w.h50 / Z50;
  });
  const realizedFloor = (q) => (cumulative && q === cq ? a : 0);   // 累计型：已录入部分不可能再「没发生」
  const qBand = (p50, w, floor = 0) => ({
    p10: round2(Math.max(floor, p50 * Math.exp(-w.h80))),
    p25: round2(Math.max(floor, p50 * Math.exp(-w.h50))),
    p50: round2(p50),
    p75: round2(p50 * Math.exp(w.h50)),
    p90: round2(p50 * Math.exp(w.h80)),
    interval_pct: p50 > 0 ? round2((Math.exp(w.h50) - 1) * 100) : null,
  });
  const sumBand = (p50, sigma, floor = 0) => ({
    p10: round2(Math.max(floor, p50 - Z80 * sigma)),
    p25: round2(Math.max(floor, p50 - Z50 * sigma)),
    p50: round2(p50),
    p75: round2(p50 + Z50 * sigma),
    p90: round2(p50 + Z80 * sigma),
    interval_pct: p50 > 0 ? round2((Z50 * sigma / p50) * 100) : null,
  });

  const half = cqIdx < 2 ? ['Q1', 'Q2'] : ['Q3', 'Q4'];
  const halfTotal = half.reduce((s, q) => s + num(projByQ[q]), 0);
  const yearTotal = QUARTERS.reduce((s, q) => s + num(projByQ[q]), 0);
  const sigmaOf = (qs) => Math.sqrt(qs.reduce((s, q) => s + num(sigQ[q]) ** 2, 0));
  const sigmaHalf = sigmaOf(half);
  const sigmaYear = sigmaOf(QUARTERS);
  const completedActualSum = pt.completedQs.reduce((s, q) => s + num(perQ[q]?.actual), 0);
  const actualSum = completedActualSum + (qProgress >= 1 ? 0 : a);
  const halfActual = half.reduce((s, q) => s + (ended(q) ? num(perQ[q]?.actual) : (q === cq ? a : 0)), 0);
  const yearActualShare = yearTotal > 0 ? clamp(actualSum / yearTotal, 0, 1) : 0;
  const futureQs = QUARTERS.filter((q) => !ended(q)).length;
  const yearTarget = QUARTERS.reduce((s, q) => s + num(perQ[q]?.target), 0);
  const halfTarget = half.reduce((s, q) => s + num(perQ[q]?.target), 0);
  // 全年达成判断的前提：目标真的覆盖了全年（每个「已有实际 或 尚未结束」的季度都必须有目标）。
  const targetQuarters = QUARTERS.filter((q) => num(perQ[q]?.target) > 0).length;
  const targetCoversYear = QUARTERS.every((q) => {
    const hasTarget = num(perQ[q]?.target) > 0;
    return hasTarget || (ended(q) && !(num(perQ[q]?.actual) > 0));
  });
  const confCeiling = insufficient || (staleDays != null && staleDays >= STALE_LOW_CONF_DAYS) ? 'low' : 'high';

  // ── 状态：全年 / 半年「已锁定」= 累计型正向指标，已确认实际 ≥ 目标（已经发生的事不再算概率）
  const yearLocked = cumulative && yearTarget > 0 && targetCoversYear && actualSum >= yearTarget;
  const halfTargetCovered = half.every((q) => num(perQ[q]?.target) > 0 || (ended(q) && !(num(perQ[q]?.actual) > 0)));
  const halfLocked = cumulative && halfTarget > 0 && halfTargetCovered && halfActual >= halfTarget;
  const quarterOver = pt.quarterOver;

  // ── 方法标签：本季看实际怎么来；含未来季度的周期看是否叠加了手工因子；不含未来季度的周期沿用本季方法
  const hasFutureIn = (qs) => qs.some((q) => QUARTERS.indexOf(q) > cqIdx && !ended(q));
  const methodFor = (qs) => (hasFutureIn(qs) ? (pt.manualFactors ? 'manual' : 'prior') : pt.method);
  const futureMethod = pt.manualFactors ? 'manual' : 'prior';

  const cqBand = qBand(closeQ, wCq, realizedFloor(cq));
  const nextBand = qBand(nextQ, wNext);
  const halfBand = sumBand(halfTotal, sigmaHalf, halfActual * (cumulative ? 1 : 0));
  const yearBand = sumBand(yearTotal, sigmaYear, cumulative ? actualSum : 0);

  // ── 达标路径反解：剩余季度统一环比 g* 使全年合计命中目标（未来季度沿用同一先验公式）
  let pathToTarget = null;
  if (direction === 'higher_better' && targetCoversYear && yearTarget > 0 && closeQ > 0) {
    const doneSum = QUARTERS.reduce((s, q) => s + (ended(q) ? num(projByQ[q]) : 0), 0);
    const futures = QUARTERS
      .map((q, idx) => ({ q, steps: idx - cqIdx }))
      .filter(({ q, steps }) => steps > 0 && !ended(q))
      .map(({ q, steps }) => ({ q, steps, k: pt.seasRel(q, cq) * factors.season_factor, target: num(perQ[q]?.target) }));
    const valueAt = (f, g) => pt.blend(f.target, closeQ * Math.pow(1 + g, pt.expo(f.steps)) * f.k).value;
    if (futures.length) {
      const totalAt = (g) => doneSum + closeQ + futures.reduce((s, f) => s + valueAt(f, g), 0);
      const currentTotal = totalAt(pt.gFrac);
      let lo = -0.99, hi = 9, required = null;
      if (totalAt(lo) <= yearTarget && totalAt(hi) >= yearTarget) {
        for (let i = 0; i < 60; i++) {
          const mid = (lo + hi) / 2;
          if (totalAt(mid) < yearTarget) lo = mid; else hi = mid;
        }
        required = (lo + hi) / 2;
      }
      pathToTarget = {
        year_target: round2(yearTarget),
        projected_total: round2(currentTotal),
        gap: round2(yearTarget - currentTotal),
        required_qoq_pct: required != null ? round2(required * 100) : null,
        applied_qoq_pct: round2(pt.baseGrowthPct),
        feasible: required != null,
        needed_quarters: required != null ? futures.map((f) => ({ quarter: f.q, value: round2(valueAt(f, required)) })) : [],
      };
    } else {
      pathToTarget = {
        year_target: round2(yearTarget),
        projected_total: round2(doneSum + closeQ),
        gap: round2(yearTarget - (doneSum + closeQ)),
        required_current_quarter: round2(Math.max(0, yearTarget - doneSum)),
        feasible: null,
        needed_quarters: [],
      };
    }
    if (yearLocked) pathToTarget.locked = true;
  }

  // ── 本季达成概率：待录入 / 数据不足 → 不给概率（对象置空，旧客户端按「无」处理；状态另给）
  const cqState = quarterOver ? 'normal' : state;
  let cqAch = null;
  let cqStateNote = null;
  if (t > 0 && !quarterOver) {
    if (cqState === 'locked') cqAch = { target: round2(t), prob_pct: 100, gap: round2(t - closeQ), state: 'locked' };
    else if (cqState === 'pending_entry' || cqState === 'insufficient') {
      cqStateNote = {
        state: cqState, target: round2(t),
        reason: cqState === 'pending_entry' ? '本季还没有录入，暂按先验' : '本季观测不足两周，暂不给达成概率',
      };
    } else {
      const pr = quarterProbability(closeQ, t, wCq, direction);
      cqAch = pr && { target: round2(t), ...pr, state: 'normal' };
    }
  } else if (t > 0 && quarterOver) {
    const pr = quarterProbability(closeQ, t, wCq, direction);
    cqAch = pr && { target: round2(t), ...pr, state: 'normal' };
  }

  let fyAch = null;
  if (targetCoversYear && yearTarget > 0) {
    if (yearLocked) {
      fyAch = { target: round2(yearTarget), actual_ytd: round2(actualSum), target_quarters: targetQuarters, prob_pct: 100, gap: round2(yearTarget - yearTotal), state: 'locked' };
    } else {
      const pr = sumProbability(yearTotal, sigmaYear, yearTarget, direction);
      fyAch = pr && { target: round2(yearTarget), actual_ytd: round2(actualSum), target_quarters: targetQuarters, ...pr, state: 'normal' };
    }
  }

  const backtestSummary = ctx.backtestSummary || null;
  const horizonState = (key) => {
    if (key === 'current_quarter') return cqState;
    if (key === 'full_year') return yearLocked ? 'locked' : 'normal';
    if (key === 'half_year') return halfLocked ? 'locked' : 'normal';
    return 'normal';
  };

  return {
    name, unit,
    path_to_target: pathToTarget,
    basis: {
      current_quarter: cq, time_progress_pct: round2(qProgress * 100),
      current_actual: round2(a), current_target: round2(t),
      attainment_pct: t > 0 ? round2((a / t) * 100) : null,
      hist_qoq_pct: round2(pt.histG), applied_growth_pct: round2(pt.baseGrowthPct), completed_quarters: pt.completedQs,
      direction,
      data_as_of: pt.asOfDate,
      observed_progress_pct: round2(pt.qObs * 100),
      stale_days: staleDays,
      pace: pt.pace != null ? round2(pt.pace) : null,
      pace_weight: pt.paceWeight != null ? round2(pt.paceWeight) : null,
      pace_capped: pt.paceCapped,
      insufficient_data: insufficient,
      completed_actual_sum: round2(completedActualSum),
      year_target: round2(yearTarget),
      season_source: pt.seas ? 'prev_year_actual' : 'none',
      season_ratios: pt.seas ? Object.fromEntries(QUARTERS.map((q) => [q, Number(pt.seasRel(q, cq).toFixed(3))])) : null,
      backtest: backtestSummary ? { mape_pct: backtestSummary.mape_pct, samples: backtestSummary.samples, quarter: backtestSummary.quarter } : null,
      calibration: wCq.source === 'empirical' ? 'empirical' : null,
      unit_conflict: ctx.unitConflict || null,
      // ── v10 新增（只加不改）──
      model: 'v10',
      method: pt.method,                                      // target / pace / prior / actual（本季）
      method_label: METHOD_LABELS[pt.method] || null,
      quarter_state: cqState,                                 // locked / pending_entry / insufficient / normal
      year_state: yearLocked ? 'locked' : 'normal',
      cumulative,
      prior: {
        value: round2(pt.prior0.value), method: pt.prior0.method, target_weight: pt.w,
        anchor_quarter: pt.anchorQ, anchor_value: round2(pt.anchorVal),
      },
      qoq_pairs: pt.pairs,
      hist_qoq_shrunk_pct: round2(pt.shrunkHistPct),
      qoq_compound: pt.compound,
      backfill: pt.backfill,                                  // 上季补录中：{quarter, recorded, projected, as_of}；Q1 时可能是上年 Q4（prev_year: true, year）
      days_to_quarter_end: daysLeft,
      interval_source: wCq.source,                            // empirical（回放残差）/ fallback（经验常数）
      composite: pt.composite || null,                        // 公司 GMV：各部门收官（自下而上合成）
    },
    quarter_projection: QUARTERS.map((q) => {
      const isActual = ended(q);
      const w = widthQ[q];
      const b = !isActual && w ? qBand(num(projByQ[q]), w, realizedFloor(q)) : null;
      return {
        quarter: q, value: round2(projByQ[q]),
        p25: b ? b.p25 : null,
        p75: b ? b.p75 : null,
        p10: b ? b.p10 : null,
        p90: b ? b.p90 : null,
        target: round2(num(perQ[q]?.target)),
        is_actual: isActual, is_current: q === cq,
        ...(pt.backfill && !pt.backfill.prev_year && q === pt.backfill.quarter ? { backfill_pending: true, recorded: pt.backfill.recorded } : {}),
      };
    }),
    horizons: [
      { key: 'current_quarter', label: '本季度', ...cqBand, confidence: capConf(gradeConf(qProgress >= 1 ? 1 : qProgress, 1), confCeiling), method: pt.method, state: horizonState('current_quarter') },
      { key: 'next_quarter', label: '下季度', ...nextBand, confidence: capConf('medium', confCeiling), method: futureMethod, state: 'normal' },
      { key: 'half_year', label: '本半年度', ...halfBand, confidence: capConf(gradeConf(yearActualShare, futureQs), confCeiling), method: methodFor(half), state: horizonState('half_year') },
      { key: 'full_year', label: '本年度', ...yearBand, confidence: capConf(gradeConf(yearActualShare, futureQs), confCeiling), method: methodFor(QUARTERS), state: horizonState('full_year') },
    ],
    achievement: {
      current_quarter: cqAch,
      current_quarter_state: cqStateNote,
      full_year: fyAch,
      full_year_target_note: targetCoversYear ? null
        : { target_quarters: targetQuarters, target_partial: round2(yearTarget), actual_ytd: round2(actualSum),
            reason: `目标只覆盖 ${targetQuarters} 个季度，不作全年达成判断` },
    },
    backtest: backtestSummary,
    year_actual_share: round2(yearActualShare),
    _closeQ: closeQ, _yearTotal: yearTotal,
  };
}

function emptyPerQ() { return {}; }

/**
 * CPS GMV 指标的日流速模型覆盖：把 cpsForecastService(元) 的各周期 P25/50/75
 * 换算成万元替换季度环比投影，并按 CPS 区间重算达成概率与本季图值。
 * 保留 basis 的环比信息用于对照；path_to_target 改为"还需日均增量"口径。
 */
// Match actual calendar ranges, not labels: a stale CPS Q2 must not replace KPI Q3.
function matchingCpsPeriods(cf, { year, cqIdx }) {
  const day = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
  const range = (m, n) => ({ start: day(year, m, 1), end: day(year, n, 0) });
  const expected = {
    current_quarter: range(cqIdx * 3, cqIdx * 3 + 3),
    next_quarter: range(cqIdx * 3 + 3, cqIdx * 3 + 6),
    half_year: range(cqIdx < 2 ? 0 : 6, cqIdx < 2 ? 6 : 12),
    full_year: range(0, 12),
  };
  const horizons = (cf.horizons || []).filter(h => {
    const wanted = expected[h.key];
    return wanted && h.baseline && h.range?.start === wanted.start && h.range?.end === wanted.end;
  });
  return horizons.length ? { ...cf, horizons } : null;
}

// 【v10 起不再调用】CPS GMV 卡改为手工 KPI 为准（Q3 实测：手工实际 1465.8 与日模型预测 ~2500 混用，
// 卡片 MAPE 66%、概率显示 ~100% 却没达成）。函数保留只为对照测试与回滚，生产路径不得再接回来。
function applyCpsDailyOverride(proj, cf) {
  const toWan = (v) => round2(num(v) / 10000);
  const byKey = new Map((cf.horizons || []).map((h) => [h.key, h]));
  if (!byKey.size) return proj;

  for (const h of proj.horizons || []) {
    const src = byKey.get(h.key);
    if (!src || !src.baseline) continue;
    h.p25 = toWan(src.baseline.p25);
    h.p50 = toWan(src.baseline.p50);
    h.p75 = toWan(src.baseline.p75);
    h.confidence = src.confidence || h.confidence;
  }

  const hQ = byKey.get('current_quarter');
  const hY = byKey.get('full_year');
  const recompute = (src, target) => {
    if (!src || !(num(target) > 0)) return null;
    const p50 = toWan(src.baseline.p50);
    const u = p50 > 0 ? Math.max(0.02, (toWan(src.baseline.p75) - p50) / p50) : 0.1;
    const pr = achieveProb(p50, u, num(target));
    return pr && { target: round2(num(target)), ...pr };
  };
  // CPS 走日流速模型重算概率，但 actual_ytd 与模型无关（它是已确认的累计实际），
  // 必须原样带过来，否则 CPS GMV 的子弹图会丢掉"实际"那一维。
  const ytd = proj.achievement?.full_year?.actual_ytd;
  const fyNew = recompute(hY, proj.achievement?.full_year?.target);
  proj.achievement = {
    current_quarter: hQ ? recompute(hQ, proj.achievement?.current_quarter?.target ?? proj.basis?.current_target) : proj.achievement?.current_quarter,
    full_year: !hY ? proj.achievement?.full_year
      : fyNew && ytd != null ? { ...fyNew, actual_ytd: ytd, target_quarters: proj.achievement?.full_year?.target_quarters } : fyNew,
    // 目标未覆盖全年的说明与模型无关，原样带过来
    full_year_target_note: proj.achievement?.full_year_target_note || null,
  };

  if (hQ) {
    const qp = (proj.quarter_projection || []).find((p) => p.is_current);
    if (qp) { qp.value = toWan(hQ.baseline.p50); qp.p25 = toWan(hQ.baseline.p25); qp.p75 = toWan(hQ.baseline.p75); }
  }
  // 下一季也换成日模型：否则 Q3 是日模型、Q4 还是 KPI 环比外推、全年又是日模型，
  // 同一张图三种口径，季度和对不上全年数
  const hN = byKey.get('next_quarter');
  if (hN && hN.baseline) {
    const qs = proj.quarter_projection || [];
    const ci = qs.findIndex((p) => p.is_current);
    const qn = ci >= 0 ? qs[ci + 1] : null;
    if (qn && !qn.is_actual) { qn.value = toWan(hN.baseline.p50); qn.p25 = toWan(hN.baseline.p25); qn.p75 = toWan(hN.baseline.p75); }
  }

  proj.basis.applied_model = 'cps_daily';
  proj.basis.cps_as_of = cf.as_of;
  proj.basis.cps_applied_horizons = [...byKey.keys()];

  if (proj.path_to_target && hY) {
    const p50Y = toWan(hY.baseline.p50);
    const gap = round2((proj.path_to_target.year_target || 0) - p50Y);
    const asOf = String(cf.as_of).slice(0, 10);
    const daysLeft = Math.max(1, Math.round((Date.parse(`${asOf.slice(0, 4)}-12-31T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86400000));
    proj.path_to_target = {
      ...proj.path_to_target,
      projected_total: p50Y,
      gap,
      model: 'cps_daily',
      required_qoq_pct: null,
      feasible: gap <= 0 ? true : null,
      needed_quarters: [],
      required_daily_uplift: gap > 0 ? round2((gap * 10000) / daysLeft) : 0, // 元/日
      days_left: daysLeft,
    };
  }
  if (hY) proj._yearTotal = toWan(hY.baseline.p50);
  return proj;
}

/**
 * 公司级 GMV 达标路径增强：CPS 日均增量参考。
 *
 * 【2026-09-03 二期 M-9 删档说明】此处原有两段代码，随本次一起删除：
 *   ① applyCompositionCheck（构成法 vs 汇总法交叉校验，分歧>10% 降置信）
 *   ② path_to_target.line_contributions（缺口按业务线全年占比分摊）
 * 两段都依赖 GMV_COMPOSITION_PARTS = GMV_COMPOSITION[1] ∪ DEPT_TOTAL_EXTRA_INDICATORS，
 * 而 2026-08-10 业务方拍板「派生整体退役、各业务线独立手工录入」后这两份配置双双为空
 *（见 utils/gmvComposition.js 的口径说明），parts 恒为 0 → 两段自 v1.35 起从未执行过一次。
 * 留着的代价不只是死代码：AI 诊断的 system prompt 至今仍向模型宣称输入里有「构成交叉校验」，
 * 前端也留着「构成校验」标签位——一个永远不会出现的承诺。
 * 选「删」而不是「补配置」的理由：构成配置的取舍是业务口径决定，不该由预测引擎替业务重启；
 * 真要恢复，gmvComposition.js 填回配置后从 git 历史取回这两段即可（口径唯一出处仍在那个文件）。
 */
function enrichGmvPath(indicators, cpsDaily) {
  const gmv = indicators.find((i) => i.name === 'GMV');
  if (!gmv?.path_to_target || !(gmv.path_to_target.gap > 0)) return;
  if (cpsDaily?.as_of) {
    const asOf = String(cpsDaily.as_of).slice(0, 10);
    const daysLeft = Math.max(1, Math.round((Date.parse(`${asOf.slice(0, 4)}-12-31T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86400000));
    gmv.path_to_target.cps_daily_uplift_ref = round2((gmv.path_to_target.gap * 10000) / daysLeft); // 元/日,全缺口压给 CPS 的参考值
    gmv.path_to_target.days_left = daysLeft;
  }
}

/**
 * KPI 行聚合（本年与上年共用，保证季节系数与预测同口径）：
 *  - 公司级(companyView)的「GMV」= 拓展组 GMV + 私域组 GMV。
 *    仅 gmvComposition 白名单部门进入公司级'GMV'聚合；其它部门仍保留各自分组视图。
 *  - 部门视图不套用该公式：部门经理仍看自己完整的 GMV。
 */
/**
 * 单位一致性（M-11）：同名指标跨部门/跨季相加前必须同单位。
 * 「合作客户(个)」和一个万元口径的同名行相加得到的数没有物理意义，
 * 而它会一路流进 p50 / 缺口 / 告警文案（实录「预计缺口 0百分比」）。
 * 按行数选出主单位；异单位行不参与该指标聚合，只记日志 + 在 basis 留痕。
 */
function dominantUnitOf(rows) {
  const byName = new Map();
  for (const r of rows || []) {
    const unit = String(r.unit || '').trim();
    if (!byName.has(r.indicator_name)) byName.set(r.indicator_name, new Map());
    const m = byName.get(r.indicator_name);
    m.set(unit, (m.get(unit) || 0) + 1);
  }
  const out = new Map();
  for (const [name, m] of byName) {
    let unit = '', best = -1;
    for (const [u, n] of m) if (n > best) { best = n; unit = u; }
    out.set(name, { unit, others: [...m.keys()].filter((u) => u !== unit) });
  }
  return out;
}

function annualCompleteness(rows, name, companyView) {
  const isTotal = companyView && name === 'GMV';
  const selected = rows.filter(r => isTotal
    ? (r.indicator_name === 'GMV' && isDeptInGmvTotal(r.dept_id)) || DEPT_TOTAL_EXTRA_INDICATORS.includes(r.indicator_name)
    : r.indicator_name === name);
  const validNumber = v => (typeof v === 'number' || typeof v === 'string')
    && String(v).trim() !== '' && Number.isFinite(Number(v));
  const subjects = new Map();
  const units = new Set();
  let valid = selected.length > 0, actual = 0, target = 0;
  for (const r of selected) {
    const key = JSON.stringify([Number(r.dept_id), r.indicator_name]);
    if (!subjects.has(key)) subjects.set(key, new Set());
    if (subjects.get(key).has(r.quarter)) valid = false;
    subjects.get(key).add(r.quarter);
    units.add(String(r.unit || '').trim());
    if (!QUARTERS.includes(r.quarter) || !validNumber(r.actual) || !validNumber(r.target)) valid = false;
    else { actual += Number(r.actual); target += Number(r.target); }
  }
  if (isTotal) {
    for (const id of DEPT_TOTAL_INCLUDED_DEPT_IDS) if (!subjects.has(JSON.stringify([Number(id), 'GMV']))) valid = false;
    for (const extra of DEPT_TOTAL_EXTRA_INDICATORS) if (!selected.some(r => r.indicator_name === extra)) valid = false;
  }
  const complete = valid && units.size === 1 && !units.has('') && [...subjects.values()].every(qs => qs.size === 4);
  // 比率类指标（客诉率等，「率/%/百分比」）的季度值不可相加：全年取各季度（主体×季度行）的均值。
  // 例如每季上限 5%、实际 2%，全年结果应是 2%/5%，而不是 8%/20%（审计 R4 P1-6）。
  // 金额/单量类仍按全年累计求和。
  const unitLabel = units.size === 1 ? [...units][0] : '';
  const divisor = isRatioLike(name, unitLabel) && selected.length ? selected.length : 1;
  return {
    complete,
    actual: complete ? actual / divisor : null,
    target: complete ? target / divisor : null,
  };
}

function applyAnnualOutcome(proj, coverage) {
  const complete = !!coverage?.complete;
  const direction = directionOf(proj.name);
  const achieved = complete && (direction === 'lower_better' ? coverage.actual <= coverage.target : coverage.actual >= coverage.target);
  proj.annual_outcome = {
    status: complete ? (achieved ? 'achieved' : 'not_achieved') : 'unknown', complete, direction,
    actual: complete ? round2(coverage.actual) : null, target: complete ? round2(coverage.target) : null,
    gap: complete ? round2(direction === 'lower_better' ? coverage.actual - coverage.target : coverage.target - coverage.actual) : null,
    reason: complete ? '已结束年度，按完整录入实际判定，不是预测概率' : '四季贡献主体、目标、实际或单位资料不完整，无法判定年度结果',
  };
  // Old clients already handle a missing achievement object; null probability inside it becomes 0%.
  proj.achievement.full_year = null;
  proj.achievement.current_quarter = null;
  proj.achievement.full_year_target_note = null;
  proj.achievement.current_quarter_state = null;
  proj.path_to_target = null;
  const h = proj.horizons.find(x => x.key === 'full_year');
  if (h) {
    h.outcome_status = proj.annual_outcome.status;
    h.is_actual = complete;
    h.label = complete ? '全年实际' : '全年资料不完整';
    h.confidence = complete ? 'high' : 'low';
    h.p25 = h.p75 = complete ? round2(coverage.actual) : null;
    // Keep the recorded partial sum for legacy charts, but never label it a complete result.
    h.p50 = complete ? round2(coverage.actual) : h.p50;
    h.is_partial = !complete;
  }
  return proj;
}

function aggregateRows(rows, companyView, asOfMap = null) {
  const byIndicator = new Map();
  const byDeptInd = new Map();
  // 主单位投票只数会进合计的行：白名单外的部门若是多数派，会把真正入账的那几行当「单位冲突」整体剔掉，
  // 公司 GMV 直接消失而不是变小（2026-09-03 复审 M6）
  const unitRows = companyView ? rows.filter((r) => !(r.indicator_name === 'GMV' && !isDeptInGmvTotal(r.dept_id))) : rows;
  const units = dominantUnitOf(unitRows);
  const unitConflicts = new Map();
  // 该行实际值的观测日（as_of）：同一聚合格取参与行里**最新**的一个
  //（合计值最后一次变化就在那天；某个部门陈旧不代表合计没动）
  const rowAsOf = (r) => (asOfMap ? asOfMap.get(Number(r.id)) || null : null);
  const mergeAsOf = (cell, day) => { if (day && (!cell.as_of || day > cell.as_of)) cell.as_of = day; };
  const addToIndicator = (name, unit, quarter, target, actual, asOf) => {
    if (!byIndicator.has(name)) byIndicator.set(name, { unit: unit || '', perQ: emptyPerQ() });
    const gi = byIndicator.get(name);
    if (!gi.perQ[quarter]) gi.perQ[quarter] = { target: 0, actual: 0, as_of: null };
    gi.perQ[quarter].target += num(target);
    gi.perQ[quarter].actual += num(actual);
    mergeAsOf(gi.perQ[quarter], asOf);
  };
  for (const r of rows || []) {
    const du = units.get(r.indicator_name) || { unit: String(r.unit || '').trim(), others: [] };
    if (du.others.length && String(r.unit || '').trim() !== du.unit) {
      // 单位不一致：本行整体退出聚合（公司级与分组产值都不要），只留痕
      const c = unitConflicts.get(r.indicator_name) || { unit: du.unit, others: du.others, dropped: 0 };
      c.dropped += 1;
      unitConflicts.set(r.indicator_name, c);
      console.warn(`[预测聚合] 指标「${r.indicator_name}」单位不一致（主单位 ${du.unit || '空'}，本行 ${r.unit || '空'}，dept ${r.dept_id} ${r.quarter}），该行不参与聚合`);
      continue;
    }
    const asOf = rowAsOf(r);
    if (companyView && r.indicator_name === 'GMV' && !isDeptInGmvTotal(r.dept_id)) {
      // 不进公司级'GMV'，但仍参与下方分组产值聚合
    } else {
      addToIndicator(r.indicator_name, r.unit, r.quarter, r.target, r.actual, asOf);
    }
    if (companyView && DEPT_TOTAL_EXTRA_INDICATORS.includes(r.indicator_name)) {
      addToIndicator('GMV', units.get('GMV')?.unit || '万元', r.quarter, r.target, r.actual, asOf);
    }

    if (MONEY_INDICATORS.includes(r.indicator_name)) {
      const key = `${r.dept_id}||${r.indicator_name}`;
      if (!byDeptInd.has(key)) byDeptInd.set(key, { dept_id: r.dept_id, name: r.indicator_name, unit: r.unit || '', perQ: emptyPerQ() });
      const gd = byDeptInd.get(key);
      if (!gd.perQ[r.quarter]) gd.perQ[r.quarter] = { target: 0, actual: 0, as_of: null };
      gd.perQ[r.quarter].target += num(r.target);
      gd.perQ[r.quarter].actual += num(r.actual);
      mergeAsOf(gd.perQ[r.quarter], asOf);
    }
  }
  for (const [name, value] of byIndicator) value.annual_coverage = annualCompleteness(rows, name, companyView);
  for (const value of byDeptInd.values()) value.annual_coverage = annualCompleteness(rows.filter(r => Number(r.dept_id) === Number(value.dept_id)), value.name, false);
  return { byIndicator, byDeptInd, unitConflicts };
}

/**
 * 纯计算：给定 KPI 行（含观测口径）与「此刻」，算出整份经营预测。
 * getForecast 负责读库；离线回放（forecastBacktestService）用 audit_logs 还原的当日输入直接调这里，
 * 两条路径共用同一套公式 —— 回放测的就是线上跑的那个模型。
 *
 * @param {object} p
 *  rows/prevRows   KPI 行（本年 / 上年；已归档指标在这里统一剔除）
 *  asOfMap         kpi_id → 实际值最后一次变化的业务日
 *  depts           [{id,name}]
 *  now             锚点时刻（Date）
 *  year            预测年度
 *  factors         影响因素（未归一化亦可）
 *  deptFilter      部门视角时的部门 id（null = 公司视角）
 *  residualModel   回放残差模型（forecastBacktestService.getResidualModel），可空 → 回落经验常数
 *  cpsDaily        CPS 日模型（只用于「CPS 联动」参考块与 GMV 路径的 CPS 参考值，不再覆盖任何 KPI 卡）
 *  priorWeight     覆盖先验目标权重（只给回放选参用）
 */
function computeForecast(p) {
  const { excludeArchived } = require('../utils/indicatorLifecycle');
  const now = p.now || new Date();
  const year = Number(p.year) || now.getFullYear();
  // year 与 now 解耦：查历史年份时锚到该年 12/31(全部季度已完成)，查未来年份锚到该年 1/1。
  const anchor = year === now.getFullYear() ? now
    : year < now.getFullYear() ? new Date(year, 11, 31, 23, 59, 59) : new Date(year, 0, 1);
  const cq = currentQuarterOf(anchor);
  const cqIdx = QUARTERS.indexOf(cq);
  const factors = normalizeFactors(p.factors);
  const qProgress = getQuarterTimeProgress(cq, year, anchor) / 100;
  const ctx = { now: anchor, year, cq, cqIdx, qProgress, factors, priorWeight: p.priorWeight };
  const rows = excludeArchived(p.rows || []);
  const prevRows = excludeArchived(p.prevRows || []);
  const deptName = new Map((p.depts || []).map((d) => [d.id, d.name]));
  const companyView = !p.deptFilter;
  const scopeKey = companyView ? 'company|0' : `dept|${p.deptFilter}`;
  const { byIndicator, byDeptInd, unitConflicts } = aggregateRows(rows, companyView, p.asOfMap || null);
  const prevAgg = aggregateRows(prevRows, companyView);
  const model = p.residualModel || null;
  const residOf = (key) => (model ? (model.series?.[key]?.resid || model.pooled?.resid || null) : null);
  const summaryOf = (key) => (model ? (model.series?.[key]?.summary || null) : null);

  // 部门级点预测（分组产值 + 公司 GMV 自下而上合成共用）
  const deptPoints = new Map();
  for (const [key, g] of byDeptInd) {
    const pctx = { ...ctx, prevPerQ: prevAgg.byDeptInd.get(key)?.perQ || null, unit: g.unit };
    const pt = projectPoint(g.name, g.perQ, pctx);
    pt.compositeKey = `dept|${g.dept_id}`;
    deptPoints.set(key, pt);
  }

  const indicators = [];
  for (const [name, { unit, perQ, annual_coverage }] of byIndicator) {
    const ictx = {
      ...ctx,
      unit,
      prevPerQ: prevAgg.byIndicator.get(name)?.perQ || null,
      unitConflict: unitConflicts.get(name) || null,
      resid: residOf(`${scopeKey}|${name}`),
      backtestSummary: summaryOf(`${scopeKey}|${name}`),
    };
    let point = projectPoint(name, perQ, ictx);
    // 公司级 GMV = 拓展组 + 运营组（白名单部门）各自预测之和（P2-10 自下而上一致）。
    // 额外指标并入总计的口径（DEPT_TOTAL_EXTRA_INDICATORS 非空）下部门行不完整，不合成，沿用聚合法。
    if (companyView && name === 'GMV' && !DEPT_TOTAL_EXTRA_INDICATORS.length) {
      const parts = [...deptPoints.entries()]
        .filter(([key]) => key.endsWith('||GMV') && isDeptInGmvTotal(Number(key.split('||')[0])))
        .map(([, pt]) => pt);
      if (parts.length) point = composePoints(point, parts);
    }
    const proj = projectIndicator(name, unit, perQ, { ...ictx, point });
    if (year < now.getFullYear()) applyAnnualOutcome(proj, annual_coverage);
    indicators.push(proj);
  }
  const priorityName = (n) => (n === 'GMV' ? 0 : n === '净利润' ? 1 : 2);
  indicators.sort((x, y) => priorityName(x.name) - priorityName(y.name) || y._yearTotal - x._yearTotal);

  // 按部门分组：每个部门的各金额指标产值预测（CPS GMV 等一律按手工 KPI，不再用日模型覆盖）
  const deptMap = new Map();
  for (const [key, { dept_id, name, unit, perQ, annual_coverage }] of byDeptInd) {
    const proj = projectIndicator(name, unit, perQ, {
      ...ctx,
      unit,
      prevPerQ: prevAgg.byDeptInd.get(key)?.perQ || null,
      unitConflict: unitConflicts.get(name) || null,
      resid: residOf(`dept|${dept_id}|${name}`),
      point: deptPoints.get(key),
    });
    if (year < now.getFullYear()) applyAnnualOutcome(proj, annual_coverage);
    if (!deptMap.has(dept_id)) deptMap.set(dept_id, { dept_id, dept_name: deptName.get(dept_id) || `部门${dept_id}`, indicators: [], _total: 0 });
    const dg = deptMap.get(dept_id);
    dg.indicators.push({
      name, unit,
      current_quarter_close: proj.horizons[0].p50,
      full_year: proj.horizons[3].p50,
      confidence: proj.horizons[3].confidence,
      attainment_pct: proj.basis.attainment_pct,
      quarter_state: proj.basis.quarter_state,
      method: proj.basis.method,
      ...(proj.annual_outcome ? { annual_outcome: proj.annual_outcome } : {}),
    });
    dg._total += num(proj.horizons[3].p50);
  }
  const dept_groups = Array.from(deptMap.values()).sort((a, b) => b._total - a._total)
    .map(({ _total, ...g }) => g);

  const cpsDaily = companyView ? (p.cpsDaily || null) : null;
  if (companyView) enrichGmvPath(indicators, cpsDaily);

  // CPS 联动：日流速模型只作「参考」展示（2026-10 业务拍板：KPI 卡一律以手工录入为准）。
  // 仅全量口径可见（部门用户不应看到全公司 CPS 流速）。
  let cps_linkage = null;
  if (companyView && cpsDaily) {
    cps_linkage = {
      as_of: cpsDaily.as_of, renewal_daily: cpsDaily.model?.renewal_daily, newsign_daily: cpsDaily.model?.newsign_daily,
      reference_only: true,
      horizons: (cpsDaily.horizons || []).map((h) => ({ key: h.key, label: h.label, p50: h.baseline.p50, confidence: h.confidence })),
    };
  }

  // 季度切换说明：季初两周内给一行解释（为什么本季数字换了口径）
  const dayInQuarter = Math.round(qProgress * quarterDays(cq, year));
  const w = p.priorWeight != null ? p.priorWeight : PRIOR_TARGET_WEIGHT;
  const priorText = w <= 0 ? '上季实际' : w >= 1 ? '本季目标' : '上季实际与目标混合';
  const quarter_switch = (year === now.getFullYear() && qProgress < 1 && dayInQuarter <= 14)
    ? {
      quarter: cq, prev_quarter: cqIdx > 0 ? QUARTERS[cqIdx - 1] : 'Q4', day: dayInQuarter,
      note: `${cq} 刚开始：先按${priorText}起算，录入满两周后转按流速`,
    }
    : null;

  return {
    as_of: formatDateInTimeZone(now),
    year, current_quarter: cq,
    quarter_time_progress_pct: round2(qProgress * 100),
    year_time_progress_pct: getYearTimeProgress(year, anchor),
    factors,
    model: {
      version: 'v10',
      prior_target_weight: p.priorWeight != null ? p.priorWeight : PRIOR_TARGET_WEIGHT,
      interval_source: model && model.pooled ? 'empirical' : 'fallback',
      backtest_as_of: model?.computed_at || null,
    },
    quarter_switch,
    indicators: indicators.map(({ _closeQ, _yearTotal, ...i }) => i),
    dept_groups,
    cps_linkage,
  };
}

async function getForecast(params = {}) {
  const now = new Date();
  const year = Number(params.year) || now.getFullYear();
  const kpiWhere = { year };
  if (params.deptFilter) kpiWhere.dept_id = params.deptFilter;
  // id/updated_at 是「观测口径」用的：收官公式要知道 actual 最后一次变化在哪天（见 projectPoint）
  const rows = await Kpi.findAll({ where: kpiWhere, attributes: ['id', 'indicator_name', 'quarter', 'unit', 'target', 'actual', 'dept_id', 'updated_at'], raw: true, systemBypass: 'dashboardForecastService：已按 params.deptFilter 收窄的经营预测计算' });
  // 实际值最后一次变化的业务日（审计日志优先、updated_at 兜底；60s 缓存，失败不阻塞）
  let asOfMap = null;
  try { asOfMap = await require('./kpiHistoryService').getKpiActualAsOfMap(rows); }
  catch (e) { console.error('[经营预测] 观测口径读取失败，退回今天:', e.message); }
  // 上年同范围行：推导自动季节系数 + Q1 先验锚点（上年 Q4）
  const prevRows = await Kpi.findAll({
    where: { ...kpiWhere, year: year - 1 },
    attributes: ['indicator_name', 'quarter', 'unit', 'target', 'actual', 'dept_id'],
    raw: true,
    systemBypass: 'dashboardForecastService：上年同范围 KPI 季节先验读取',
  }).catch(() => []);
  const depts = await Department.findAll({ attributes: ['id', 'name'], raw: true });

  const companyView = !params.deptFilter;
  // CPS 日流速模型：只用于公司视角的「CPS 联动（参考）」块，KPI 卡不再被它覆盖（2026-10 业务拍板：手工为主）
  let cpsDaily = null;
  if (companyView) {
    try {
      const anchor = year === now.getFullYear() ? now : year < now.getFullYear() ? new Date(year, 11, 31, 23, 59, 59) : new Date(year, 0, 1);
      const cf = await cpsForecastService.getForecast({});
      if (!cf.insufficient_data) cpsDaily = matchingCpsPeriods(cf, { year, cqIdx: QUARTERS.indexOf(currentQuarterOf(anchor)) });
    } catch (e) { /* CPS 模型失败不影响主预测 */ }
  }

  // 回放残差模型（区间与概率；失败/无样本 → null 回落经验常数，不阻塞）
  let residualModel = null;
  if (params.residualModel !== undefined) residualModel = params.residualModel;
  else {
    try { residualModel = await require('./forecastBacktestService').getResidualModel(); }
    catch (e) { console.error('[经营预测] 回放残差模型读取失败，区间回落经验常数:', e.message); }
  }

  return computeForecast({
    rows, asOfMap, prevRows, depts, now, year, factors: params.factors,
    deptFilter: params.deptFilter || null, residualModel, cpsDaily,
  });
}

module.exports = {
  getForecast,
  INDICATOR_DIRECTIONS,
  directionOf,
  computeForecast,
  METHOD_LABELS,
  _internal: {
    normalizeFactors, historicalQoQ, historicalQoQStats, currentQuarterOf, projectIndicator, projectPoint, finalizeProjection,
    composePoints, normCdf, achieveProb, quarterProbability, sumProbability, survivalAbs, matchingCpsPeriods,
    seasonalRatios, aggregateRows, applyCpsDailyOverride, enrichGmvPath, annualCompleteness, applyAnnualOutcome,
    quarterProgressAt, quarterDays, capConf, dominantUnitOf, isCumulative, bucketOfDays, daysToQuarterEnd, quarterEndStr,
    currentQuarterWidth, futureWidth, closeFormula,
    PACE_PRIOR, MIN_OBS_PROGRESS, ZERO_ACTUAL_PROGRESS, NARROW_MIN_SAMPLES, PRIOR_TARGET_WEIGHT, QOQ_SHRINK_K,
    MIN_QOQ_PAIRS_COMPOUND, BACKFILL_WINDOW_DAYS, Z50, Z80,
  },
};
