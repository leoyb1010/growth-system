/**
 * 驾驶舱「经营预测」引擎（自然季度口径，区别于"往前3个月"）。
 *
 * 方法（严谨、可解释、对稀疏数据稳健）：
 *  1. 本季度收官 = run-rate 与目标按"季度时间进度"加权混合：
 *     收官 = w·(actual/时间进度) + (1−w)·target，w=时间进度。
 *  2. 环比基准 = 本年已完成自然季度的实际 QoQ 增速(数据不足则 0)。
 *  3. 下季度/本半年度/本年度 = 以收官为起点，按 (环比+自定义因子) 逐季滚动；已完成季度用实际。
 *  4. 输出 P50 + 区间 + 置信(已发生越多越准)。
 *  5. 联动 CPS 日流速(复用 cpsForecastService)。
 *  6. 按部门分组(各部门 KPI = 该组产值，项目滚动进部门 KPI)，给"分组产值预测"。
 *
 * 自定义影响因素(factors)：scenario(乐观/中性/保守)、global_growth(季度环比%)、
 *   season_factor(季节系数)、event_pct(事件加成%)、indicator_overrides(按指标增速%)。
 */
const { Kpi, Department } = require('../models');
const { getQuarterTimeProgress, getYearTimeProgress } = require('../utils/timeProgress');
const { isDeptInGmvTotal, DEPT_TOTAL_EXTRA_INDICATORS, GMV_COMPOSITION } = require('../utils/gmvComposition');
const cpsForecastService = require('./cpsForecastService');

const QUARTERS = ['Q1', 'Q2', 'Q3', 'Q4'];
const SCENARIO_BIAS = { optimistic: 10, neutral: 0, conservative: -10 };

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
  if (!rates.length) return 0;
  const avg = rates.reduce((s, r) => s + r, 0) / rates.length;
  return clamp(avg * 100, -50, 100);
}

function gradeConf(actualShare, projectedQuarters) {
  if (actualShare >= 0.85) return 'high';
  if (projectedQuarters >= 3 || actualShare < 0.2) return 'low';
  return 'medium';
}

// 标准正态 CDF（Abramowitz-Stegun 近似，误差 <7.5e-8）
function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-z * z / 2);
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}

// 达成概率：band 的 p25/p75 视作四分位 → σ = p50·u/0.674；正态近似。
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

// 核心：把某指标的 perQ(每季 {target,actual}) 投影成 4 周期 + basis。
// ctx.prevPerQ（上年同指标同范围的 perQ）存在且够 3 季时启用自动季节系数。
function projectIndicator(name, unit, perQ, ctx) {
  const { now, year, cq, cqIdx, qProgress, factors, prevPerQ, calib } = ctx;
  const direction = directionOf(name);
  const seas = seasonalRatios(prevPerQ);
  const seasAdj = (q) => (seas ? clamp((seas[q] || 1) / (seas[cq] || 1), 0.5, 2) : 1);
  const completedQs = QUARTERS.filter((q) => getQuarterTimeProgress(q, year, now) >= 100 && (num(perQ[q]?.target) > 0 || num(perQ[q]?.actual) > 0));
  const histG = historicalQoQ(perQ, completedQs, seas);
  const baseGrowthPct = (factors.global_growth != null ? factors.global_growth : histG)
    + (factors.indicator_overrides[name] || 0) + factors.event_pct + SCENARIO_BIAS[factors.scenario];
  const gFrac = baseGrowthPct / 100;

  const cqData = perQ[cq] || { target: 0, actual: 0 };
  const t = num(cqData.target), a = num(cqData.actual);
  let closeQ;
  if (t <= 0 && a <= 0) closeQ = 0;
  else {
    // 季度极早期(前 ~5%)run-rate = a/进度 会把头几天的偶发值放大几十倍。
    // 进度地板 0.05 + 权重地板不变，使早期收官以目标为主、run-rate 只做微调。
    const effProgress = Math.max(qProgress, 0.05);
    const runRate = a > 0 ? a / effProgress : t;
    const w = clamp(qProgress, 0.1, 1);
    closeQ = w * runRate + (1 - w) * t;
  }

  const projByQ = {};
  QUARTERS.forEach((q, idx) => {
    const tp = getQuarterTimeProgress(q, year, now);
    if (tp >= 100) { projByQ[q] = num(perQ[q]?.actual); return; }
    if (q === cq) { projByQ[q] = closeQ; return; }
    const steps = idx - cqIdx;
    // 环比外推 × 自动季节系数(上年推导,相对本季归一) × 手动季节滑杆(用户叠加)
    projByQ[q] = steps > 0 ? closeQ * Math.pow(1 + gFrac, steps) * seasAdj(q) * factors.season_factor : closeQ;
  });

  let nextQ;
  if (cqIdx < 3) nextQ = projByQ[QUARTERS[cqIdx + 1]];
  else nextQ = closeQ * (1 + gFrac) * seasAdj('Q1') * factors.season_factor; // 跨年 Q1 用其季节系数

  const half = cqIdx < 2 ? ['Q1', 'Q2'] : ['Q3', 'Q4'];
  const halfTotal = half.reduce((s, q) => s + num(projByQ[q]), 0);
  const yearTotal = QUARTERS.reduce((s, q) => s + num(projByQ[q]), 0);
  const actualSum = completedQs.reduce((s, q) => s + num(perQ[q]?.actual), 0) + (qProgress >= 1 ? 0 : a);
  const yearActualShare = yearTotal > 0 ? clamp(actualSum / yearTotal, 0, 1) : 0;
  const futureQs = QUARTERS.filter((q) => getQuarterTimeProgress(q, year, now) < 100).length;
  const cqUnc = clamp((1 - qProgress) * 0.25, 0.02, 0.25);
  const band = (p50, u) => ({ p25: round2(Math.max(0, p50 * (1 - u))), p50: round2(p50), p75: round2(p50 * (1 + u)) });
  const yearTarget = QUARTERS.reduce((s, q) => s + num(perQ[q]?.target), 0);
  // 全年达成判断的前提：目标真的覆盖了全年。
  // 反例：CPS GMV 只在 Q3 有一行 KPI(1666)，Q4 没目标 → 「全年目标 1666」其实是一个季度的目标，
  // 却被拿去和四个季度的预测收官比，算出「超目标 +7,489、概率 100%」，纯属口径错配。
  // 规则：每个「已有实际 或 尚未结束」的季度都必须有目标；从未开始记录的历史空季(0 实际 0 目标)不苛求。
  const targetQuarters = QUARTERS.filter((q) => num(perQ[q]?.target) > 0).length;
  const targetCoversYear = QUARTERS.every((q) => {
    const hasTarget = num(perQ[q]?.target) > 0;
    const ended = getQuarterTimeProgress(q, year, now) >= 100;
    const hasActual = num(perQ[q]?.actual) > 0;
    return hasTarget || (ended && !hasActual);
  });
  // 全年带宽：基础(未来季度越多越宽) + 回测校准(历史 MAPE 大于基础带宽时按 0.8×MAPE 放宽)
  let yearUnc = clamp(0.05 + futureQs * 0.06, 0.05, 0.4);
  if (calib && calib.mape_pct != null) {
    yearUnc = clamp(Math.max(yearUnc, (calib.mape_pct / 100) * 0.8), 0.05, 0.5);
  }

  // 达标路径反解：解"剩余季度需要统一环比 g*"使全年合计恰好命中目标。
  // 纯确定性(二分)，只对正向指标、有全年目标、且还有未来季度时计算。
  const yearTargetForPath = QUARTERS.reduce((s, q) => s + num(perQ[q]?.target), 0);
  let pathToTarget = null;
  // targetCoversYear 门：目标只覆盖 1~2 季时，「全年目标」是残缺的，
  // 用它反解 Q4 执行数会系统性低估，还与页面「不作达成判断」的免责声明自相矛盾（审计遗留 3）
  if (direction === 'higher_better' && targetCoversYear && yearTargetForPath > 0 && closeQ > 0) {
    const doneSum = QUARTERS.reduce((s, q) => s + (getQuarterTimeProgress(q, year, now) >= 100 ? num(perQ[q]?.actual) : 0), 0);
    const futures = QUARTERS
      .map((q, idx) => ({ q, steps: idx - cqIdx }))
      .filter(({ q, steps }) => steps > 0 && getQuarterTimeProgress(q, year, now) < 100)
      .map(({ q, steps }) => ({ q, steps, k: seasAdj(q) * factors.season_factor }));
    if (futures.length) {
      const totalAt = (g) => doneSum + closeQ + futures.reduce((s, f) => s + closeQ * Math.pow(1 + g, f.steps) * f.k, 0);
      const currentTotal = totalAt(gFrac);
      // f(g) 单调递增；g* 超出 [-0.99, 9] 视为不可行/无需追赶
      let lo = -0.99, hi = 9, required = null;
      if (totalAt(lo) <= yearTargetForPath && totalAt(hi) >= yearTargetForPath) {
        for (let i = 0; i < 60; i++) {
          const mid = (lo + hi) / 2;
          if (totalAt(mid) < yearTargetForPath) lo = mid; else hi = mid;
        }
        required = (lo + hi) / 2;
      }
      pathToTarget = {
        year_target: round2(yearTargetForPath),
        projected_total: round2(currentTotal),
        gap: round2(yearTargetForPath - currentTotal), // >0 需追赶
        required_qoq_pct: required != null ? round2(required * 100) : null,
        applied_qoq_pct: round2(baseGrowthPct),
        feasible: required != null,
        needed_quarters: required != null
          ? futures.map((f) => ({ quarter: f.q, value: round2(closeQ * Math.pow(1 + required, f.steps) * f.k) }))
          : [],
      };
    } else {
      // 已到 Q4：没有可调的未来季度，只报"本季还需完成多少"
      const doneCompleted = QUARTERS.reduce((s, q) => s + (getQuarterTimeProgress(q, year, now) >= 100 ? num(perQ[q]?.actual) : 0), 0);
      pathToTarget = {
        year_target: round2(yearTargetForPath),
        projected_total: round2(doneCompleted + closeQ),
        gap: round2(yearTargetForPath - (doneCompleted + closeQ)),
        required_current_quarter: round2(Math.max(0, yearTargetForPath - doneCompleted)),
        feasible: null,
        needed_quarters: [],
      };
    }
  }

  return {
    name, unit,
    path_to_target: pathToTarget,
    basis: {
      current_quarter: cq, time_progress_pct: round2(qProgress * 100),
      current_actual: round2(a), current_target: round2(t),
      attainment_pct: t > 0 ? round2((a / t) * 100) : null,
      hist_qoq_pct: round2(histG), applied_growth_pct: round2(baseGrowthPct), completed_quarters: completedQs,
      direction,
      season_source: seas ? 'prev_year_actual' : 'none',
      season_ratios: seas ? Object.fromEntries(QUARTERS.map((q) => [q, Number(seasAdj(q).toFixed(3))])) : null,
      backtest: calib || null, // {mape_pct, samples}:历史预测准确率(样本≥3 才参与带宽校准)
    },
    quarter_projection: QUARTERS.map((q) => ({
      quarter: q, value: round2(projByQ[q]),
      p25: getQuarterTimeProgress(q, year, now) >= 100 ? null : round2(Math.max(0, num(projByQ[q]) * (1 - (q === cq ? cqUnc : 0.18)))),
      p75: getQuarterTimeProgress(q, year, now) >= 100 ? null : round2(num(projByQ[q]) * (1 + (q === cq ? cqUnc : 0.18))),
      target: round2(num(perQ[q]?.target)),
      is_actual: getQuarterTimeProgress(q, year, now) >= 100, is_current: q === cq,
    })),
    horizons: [
      { key: 'current_quarter', label: '本季度', ...band(closeQ, cqUnc), confidence: gradeConf(qProgress >= 1 ? 1 : qProgress, 1) },
      { key: 'next_quarter', label: '下季度', ...band(nextQ, 0.18), confidence: 'medium' },
      { key: 'half_year', label: '本半年度', ...band(halfTotal, half.includes(cq) ? cqUnc + 0.05 : 0.15), confidence: gradeConf(yearActualShare, futureQs) },
      { key: 'full_year', label: '本年度', ...band(yearTotal, yearUnc), confidence: gradeConf(yearActualShare, futureQs) },
    ],
    // 目标达成概率：本季 vs 本季目标、全年 vs 全年目标(四季目标合计)；方向感知(客诉率等反向指标按 P(X≤target))
    achievement: {
      current_quarter: achieveProb(closeQ, cqUnc, t, direction) && { target: round2(t), ...achieveProb(closeQ, cqUnc, t, direction) },
      // actual_ytd 是年内已确认的累计实际（已结季度实际之和 + 当季至今），
      // 主控台的子弹图要把「实际 / 预测收官 / 目标」画在同一条轨上，缺它就少一维。
      // 纯新增字段，不改动 target / prob_pct / gap 的既有含义。
      full_year: targetCoversYear ? (achieveProb(yearTotal, yearUnc, yearTarget, direction) && {
        target: round2(yearTarget),
        actual_ytd: round2(actualSum),
        target_quarters: targetQuarters,
        ...achieveProb(yearTotal, yearUnc, yearTarget, direction),
      }) : null,
      // 目标没覆盖到全年时明说，前端据此显示「目标仅覆盖 n 季」而不是一个空位
      full_year_target_note: targetCoversYear ? null
        : { target_quarters: targetQuarters, target_partial: round2(yearTarget), actual_ytd: round2(actualSum),
            reason: `目标只覆盖 ${targetQuarters} 个季度，不作全年达成判断` },
    },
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
    current_quarter: recompute(hQ, proj.achievement?.current_quarter?.target ?? proj.basis?.current_target),
    full_year: fyNew && ytd != null ? { ...fyNew, actual_ytd: ytd, target_quarters: proj.achievement?.full_year?.target_quarters } : fyNew,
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

// 公司级 GMV 当前直接由白名单部门汇总行组成；构成清单为空。
// 保留交叉校验入口，未来只有在业务明确重启构成项时才由 gmvComposition 配置启用。
const GMV_COMPOSITION_PARTS = [
  ...(GMV_COMPOSITION[1] || []).map((c) => c.indicator),
  ...DEPT_TOTAL_EXTRA_INDICATORS,
];

/** 构成法 vs 汇总法交叉校验：分歧>10% 把 GMV 半年/全年置信降为 low 并输出提示 */
function applyCompositionCheck(indicators) {
  const gmv = indicators.find((i) => i.name === 'GMV');
  if (!gmv) return;
  const parts = indicators.filter((i) => GMV_COMPOSITION_PARTS.includes(i.name));
  if (parts.length < 2) return;
  const direct = num(gmv.horizons?.find((h) => h.key === 'full_year')?.p50);
  if (!(direct > 0)) return;
  const composed = round2(parts.reduce((s, p) => s + num(p.horizons?.find((h) => h.key === 'full_year')?.p50), 0));
  const divergencePct = round2((Math.abs(composed - direct) / direct) * 100);
  gmv.basis.composition_check = {
    composed_p50: composed,
    direct_p50: round2(direct),
    divergence_pct: divergencePct,
    components: parts.map((p) => p.name),
    diverged: divergencePct > 10,
  };
  if (divergencePct > 10) {
    for (const h of gmv.horizons || []) {
      if (h.key === 'full_year' || h.key === 'half_year') h.confidence = 'low';
    }
    gmv.basis.composition_note = `构成法合计 ${composed} 万与汇总法 ${round2(direct)} 万分歧 ${divergencePct}%（>10%），全年/半年预测已按「把握有限」处理；建议核对构成行与汇总行录入`;
  }
}

/** 公司级 GMV 达标路径增强：缺口按业务线全年占比分摊 + CPS 日均增量参考 */
function enrichGmvPath(indicators, cpsDaily) {
  const gmv = indicators.find((i) => i.name === 'GMV');
  if (!gmv?.path_to_target || !(gmv.path_to_target.gap > 0)) return;
  const parts = indicators.filter((i) => GMV_COMPOSITION_PARTS.includes(i.name));
  const shares = parts
    .map((p) => ({ name: p.name, fy: Math.max(0, num(p.horizons?.find((h) => h.key === 'full_year')?.p50)) }))
    .filter((p) => p.fy > 0);
  const total = shares.reduce((s, p) => s + p.fy, 0);
  if (total > 0) {
    gmv.path_to_target.line_contributions = shares.map((p) => ({
      name: p.name,
      share_pct: round2((p.fy / total) * 100),
      needed_extra: round2(gmv.path_to_target.gap * (p.fy / total)),
    }));
  }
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
function aggregateRows(rows, companyView) {
  const byIndicator = new Map();
  const byDeptInd = new Map();
  const addToIndicator = (name, unit, quarter, target, actual) => {
    if (!byIndicator.has(name)) byIndicator.set(name, { unit: unit || '', perQ: emptyPerQ() });
    const gi = byIndicator.get(name);
    if (!gi.perQ[quarter]) gi.perQ[quarter] = { target: 0, actual: 0 };
    gi.perQ[quarter].target += num(target);
    gi.perQ[quarter].actual += num(actual);
  };
  for (const r of rows || []) {
    if (companyView && r.indicator_name === 'GMV' && !isDeptInGmvTotal(r.dept_id)) {
      // 不进公司级'GMV'，但仍参与下方分组产值聚合
    } else {
      addToIndicator(r.indicator_name, r.unit, r.quarter, r.target, r.actual);
    }
    if (companyView && DEPT_TOTAL_EXTRA_INDICATORS.includes(r.indicator_name)) {
      addToIndicator('GMV', '万元', r.quarter, r.target, r.actual);
    }

    if (MONEY_INDICATORS.includes(r.indicator_name)) {
      const key = `${r.dept_id}||${r.indicator_name}`;
      if (!byDeptInd.has(key)) byDeptInd.set(key, { dept_id: r.dept_id, name: r.indicator_name, unit: r.unit || '', perQ: emptyPerQ() });
      const gd = byDeptInd.get(key);
      if (!gd.perQ[r.quarter]) gd.perQ[r.quarter] = { target: 0, actual: 0 };
      gd.perQ[r.quarter].target += num(r.target);
      gd.perQ[r.quarter].actual += num(r.actual);
    }
  }
  return { byIndicator, byDeptInd };
}

async function getForecast(params = {}) {
  const now = new Date();
  const year = Number(params.year) || now.getFullYear();
  // year 与 now 解耦：查历史年份时锚到该年 12/31(全部季度已完成)，查未来年份锚到该年 1/1。
  // 否则会把"今年的当前季度/时间进度"错误套在其他年份的 KPI 上。
  const anchor = year === now.getFullYear() ? now
    : year < now.getFullYear() ? new Date(year, 11, 31, 23, 59, 59)
      : new Date(year, 0, 1);
  const cq = currentQuarterOf(anchor);
  const cqIdx = QUARTERS.indexOf(cq);
  const factors = normalizeFactors(params.factors);
  const qProgress = getQuarterTimeProgress(cq, year, anchor) / 100;
  const ctx = { now: anchor, year, cq, cqIdx, qProgress, factors };

  const kpiWhere = { year };
  if (params.deptFilter) kpiWhere.dept_id = params.deptFilter;
  const { excludeArchived } = require('../utils/indicatorLifecycle');
  // 已归档指标（业务已停）不参与预测：否则会每周固定刷出「达成概率 0%」的假告急
  const rows = excludeArchived(
    await Kpi.findAll({ where: kpiWhere, attributes: ['indicator_name', 'quarter', 'unit', 'target', 'actual', 'dept_id'], raw: true })
  );
  // 上年同范围行：推导自动季节系数（同聚合口径，保证同尺度可比）
  const prevRows = await Kpi.findAll({
    where: { ...kpiWhere, year: year - 1 },
    attributes: ['indicator_name', 'quarter', 'unit', 'target', 'actual', 'dept_id'],
    raw: true,
  }).catch(() => []);
  const depts = await Department.findAll({ attributes: ['id', 'name'], raw: true });
  const deptName = new Map(depts.map((d) => [d.id, d.name]));

  const companyView = !params.deptFilter;
  const { byIndicator, byDeptInd } = aggregateRows(rows, companyView);
  const prevAgg = aggregateRows(prevRows, companyView);

  // CPS 日流速模型（一次查询复用：CPS GMV 指标覆盖 + 公司级联动展示）。
  // 全量口径与 'CPS GMV' KPI 行一致；部门视图仅当该视图含 CPS GMV 行(记在运营组)时才需要。
  let cpsDaily = null;
  const needCps = companyView || rows.some((r) => r.indicator_name === 'CPS GMV');
  if (needCps) {
    try {
      const cf = await cpsForecastService.getForecast({});
      if (!cf.insufficient_data) cpsDaily = cf;
    } catch (e) { /* CPS 模型失败不影响主预测 */ }
  }

  // 回测校准预载（仅公司级；6h 缓存,无历史快照时为空,不阻塞）
  const calibMap = new Map();
  if (companyView) {
    const forecastAccuracyService = require('./forecastAccuracyService');
    await Promise.all([...byIndicator.keys()].map(async (n) => {
      const c = await forecastAccuracyService.getCalibration({ indicator: n, year }).catch(() => null);
      if (c) calibMap.set(n, c);
    }));
  }

  const indicators = [];
  for (const [name, { unit, perQ }] of byIndicator) {
    const proj = projectIndicator(name, unit, perQ, {
      ...ctx,
      prevPerQ: prevAgg.byIndicator.get(name)?.perQ || null,
      calib: calibMap.get(name) || null,
    });
    // CPS GMV：季度环比换成日流速模型（精度远高于环比外推）
    if (name === 'CPS GMV' && cpsDaily) applyCpsDailyOverride(proj, cpsDaily);
    indicators.push(proj);
  }
  const priorityName = (n) => (n === 'GMV' ? 0 : n === '净利润' ? 1 : 2);
  indicators.sort((x, y) => priorityName(x.name) - priorityName(y.name) || y._yearTotal - x._yearTotal);

  // 公司级：构成法交叉校验（CPS 日模型+其余构成环比 合计 vs 汇总法 QoQ），分歧>10% 降置信
  if (companyView) applyCompositionCheck(indicators);

  // 按部门分组：每个部门的各金额指标产值预测（同样启用季节系数与 CPS 日模型覆盖）
  const deptMap = new Map();
  for (const { dept_id, name, unit, perQ } of byDeptInd.values()) {
    const proj = projectIndicator(name, unit, perQ, {
      ...ctx,
      prevPerQ: prevAgg.byDeptInd.get(`${dept_id}||${name}`)?.perQ || null,
    });
    if (name === 'CPS GMV' && cpsDaily) applyCpsDailyOverride(proj, cpsDaily);
    if (!deptMap.has(dept_id)) deptMap.set(dept_id, { dept_id, dept_name: deptName.get(dept_id) || `部门${dept_id}`, indicators: [], _total: 0 });
    const dg = deptMap.get(dept_id);
    dg.indicators.push({
      name, unit,
      current_quarter_close: proj.horizons[0].p50,
      full_year: proj.horizons[3].p50,
      confidence: proj.horizons[3].confidence,
      attainment_pct: proj.basis.attainment_pct,
    });
    dg._total += num(proj.horizons[3].p50);
  }
  const dept_groups = Array.from(deptMap.values()).sort((a, b) => b._total - a._total)
    .map(({ _total, ...g }) => g);

  // 公司级 GMV 达标路径增强：按业务线分摊缺口 + CPS 日均增量参考
  if (companyView) enrichGmvPath(indicators, cpsDaily);

  // CPS 联动：仅全量口径(非部门过滤)用户可见。部门用户已按 deptFilter 收窄产值预测，
  // 不应再看到全公司 CPS 续费/新签流速(与 P1-3 数据隔离一致)。复用上方 cpsDaily,不重复查询。
  let cps_linkage = null;
  if (companyView && cpsDaily) {
    cps_linkage = {
      as_of: cpsDaily.as_of, renewal_daily: cpsDaily.model?.renewal_daily, newsign_daily: cpsDaily.model?.newsign_daily,
      horizons: (cpsDaily.horizons || []).map((h) => ({ key: h.key, label: h.label, p50: h.baseline.p50, confidence: h.confidence })),
    };
  }

  return {
    as_of: now.toISOString().slice(0, 10),
    year, current_quarter: cq,
    quarter_time_progress_pct: round2(qProgress * 100),
    year_time_progress_pct: getYearTimeProgress(year, now),
    factors,
    indicators: indicators.map(({ _closeQ, _yearTotal, ...i }) => i),
    dept_groups,
    cps_linkage,
  };
}

module.exports = {
  getForecast,
  INDICATOR_DIRECTIONS,
  directionOf,
  _internal: {
    normalizeFactors, historicalQoQ, currentQuarterOf, projectIndicator, normCdf, achieveProb,
    seasonalRatios, aggregateRows, applyCpsDailyOverride, applyCompositionCheck, enrichGmvPath,
  },
};
