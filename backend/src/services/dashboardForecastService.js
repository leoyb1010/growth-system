/**
 * 驾驶舱「经营预测」引擎（自然季度口径，区别于"往前3个月"）。
 *
 * 方法（严谨、可解释、对稀疏数据稳健）：
 *  1. 本季度收官 = 已录入实际 + 剩余期按「实际流速与目标节奏的混合」补齐（v7，详见 projectIndicator）。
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

  /* ── 本季收官 v7（2026-09-03，替换 v1~v6 的加权混合式）──────────────────────
   * 旧式：effProgress = max(q,0.05)；runRate = a>0 ? a/effProgress : t；
   *       w = clamp(q,0.1,1)；closeQ = w·runRate + (1−w)·t
   * 缺陷（代数级，非参数级）：q ≥ 0.1 时 w 与 runRate 的分母同为 q，w·runRate ≡ a，
   *       于是 closeQ ≡ a + (1−q)·t —— 「已录入 + 剩余时间按目标节奏」，
   *       **实际流速被完全消掉**。后果三条，生产全部实测到：
   *         ① 落后者被预测追平（本季达成 50%/69% 的指标一律预测成 81% 目标）；
   *         ② 领先者被压低（运营组达成 292%，收官只给 774 而非按流速的 1016）；
   *         ③ a 不动而 q 每天涨 → p50 每天掉 t/92（GMV 24.1 万/天），
   *            8 月 15 条「下修/缺口扩大」告警全部出自这条锯齿，无一对应真实下滑。
   *
   * 新式：closeQ = a + (1 − qObs) · [ λ·pace + (1−λ)·t ]
   *   pace = a / qObs          实际流速（季初至观测点的季度化速度），真正参与结果
   *   qObs = 观测口径进度      数据只观测到 as_of（实际值最后一次变化）那天为止；
   *                            未录入的日子是「未知」不是「零」，故用 qObs 而不是今天的 q。
   *                            两次录入之间 qObs 冻结 → closeQ 恒定 → 锯齿消失。
   *                            不设冻结上限：长期不录由 stale_days / 置信 low 明示，数字本身不动。
   *   λ    = qObs/(qObs+PACE_PRIOR)  信息权重：季初偏目标（信息少）、季末偏流速（信息足）；
   *                            叠加 MIN_OBS_PROGRESS 地板，保留季度极早期的防爆保护。
   * 极端核对：qObs→1 时 closeQ→a（季末等于实际）；a=0 见下方 insufficient 分支。
   * ------------------------------------------------------------------------ */
  const asOfDate = cqData.as_of || null;
  const qAsOf = quarterProgressAt(asOfDate, cq, year);
  // 观测进度的上界按「今天结束时」算，不按此刻：as_of 的粒度就是天，
  // 用此刻会让「今天刚录完」的那一份比明天多算半天分母，凭空造出一次日内跳变。
  const qToday = Math.max(
    getQuarterTimeProgress(cq, year, new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59)) / 100,
    MIN_OBS_PROGRESS,
  );
  // 季度已结束（查历史年份时锚点落在 12/31，本季即已完结季）：观测窗就是整季，
  // closeQ 必须收敛回实际值本身，不能再按"剩余时间"补一段——那是把已经发生的事又预测一遍。
  const quarterOver = qProgress >= 1;
  const qObs = quarterOver ? 1
    : clamp(qAsOf != null ? qAsOf : qProgress, MIN_OBS_PROGRESS, qToday);
  const staleDays = (quarterOver || qAsOf == null) ? null
    : Math.max(0, Math.round((qProgress - qAsOf) * quarterDays(cq, year)));

  let closeQ; let pace = null; let paceWeight = null; let paceCapped = false; let insufficient = false;
  if (t <= 0 && a <= 0) closeQ = 0;
  else if (a <= 0) {
    // 零实际：旧式 runRate 兜底成 t，于是「一条没录」的指标被预测成刚好达标
    // （生产实测「其他新形态GMV」8/7–8/14：a=0 → p50 = 目标 257.1、全年概率 97.63%）。
    // 现在只按剩余时间给目标节奏，并标 insufficient_data：置信 low、不参与告警评估。
    // 零实际没有「观测点」可言（行从建起就是 0，as_of 落在季初甚至季前）：剩余节奏按**今天**的进度给，
    // 否则 qObs 被地板压到 5%，p50 ≈ 0.95×目标——又变回「一条没录预测成刚好达标」。
    closeQ = Math.max(0, 1 - qProgress) * t;
    insufficient = qProgress >= ZERO_ACTUAL_PROGRESS;
  } else {
    pace = a / qObs;
    // v8 护栏：pace 夹到 ≤ 3×目标（有目标时）；观测进度 <15% 时 λ=0 只按目标节奏。
    // basis.pace 仍报测得的原始流速（供核对），pace_capped / pace_weight 说明实际用了什么。
    paceCapped = t > 0 && qObs < PACE_CAP_MAX_OBS && pace > PACE_CAP_MULTIPLE * t;
    const paceUsed = paceCapped ? PACE_CAP_MULTIPLE * t : pace;
    paceWeight = qObs < EARLY_OBS_PROGRESS ? 0 : qObs / (qObs + PACE_PRIOR);
    closeQ = a + Math.max(0, 1 - qObs) * (paceWeight * paceUsed + (1 - paceWeight) * t);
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
  const completedActualSum = completedQs.reduce((s, q) => s + num(perQ[q]?.actual), 0);
  const actualSum = completedActualSum + (qProgress >= 1 ? 0 : a);
  const yearActualShare = yearTotal > 0 ? clamp(actualSum / yearTotal, 0, 1) : 0;
  const futureQs = QUARTERS.filter((q) => getQuarterTimeProgress(q, year, now) < 100).length;
  // 本季带宽：剩余时间越多越宽 + 「观测点到今天」这段外推期的额外不确定（数据越陈旧越宽）
  const cqUnc = clamp((1 - qProgress) * 0.25 + Math.min(staleDays || 0, 30) / 92 * 0.3, 0.02, 0.35);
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
  // 置信天花板：零实际(数据不足) → low；数据陈旧 → low；否则不限制
  const confCeiling = insufficient || (staleDays != null && staleDays >= STALE_LOW_CONF_DAYS) ? 'low' : 'high';
  // 全年带宽：基础(未来季度越多越宽) + 回测校准（双向）。
  // 此前只放宽不收窄：回测证明模型很准时，区间仍按经验常数张着，P25/P75 与达成概率一起虚。
  // 现在：MAPE 大于基础带宽 → 放宽（老行为）；MAPE 明显更小且样本够厚 → 收窄，但不低于 0.05
  //（5% 是"模型再准也测不出来"的地板：口径变更、漏录、季末补录都在这个量级）。
  let yearUnc = clamp(0.05 + futureQs * 0.06, 0.05, 0.4);
  let calibDirection = null;
  if (calib && calib.mape_pct != null) {
    const fromMape = (calib.mape_pct / 100) * 0.8;
    if (fromMape > yearUnc) { yearUnc = clamp(fromMape, 0.05, 0.5); calibDirection = 'widen'; }
    else if ((calib.samples || 0) >= NARROW_MIN_SAMPLES) {
      yearUnc = clamp(Math.max(fromMape, 0.05), 0.05, yearUnc); calibDirection = 'narrow';
    }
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
      // ── 观测口径（v7 新增，前端/告警/回放都读这几个）──
      data_as_of: asOfDate,                                  // 实际值最后一次变化的业务日
      observed_progress_pct: round2(qObs * 100),             // 收官公式真正用的进度（冻结点）
      stale_days: staleDays,                                 // 观测点到今天的天数（外推期）
      pace: pace != null ? round2(pace) : null,              // 实际流速折年化到整季（测得值，未夹）
      pace_weight: paceWeight != null ? round2(paceWeight) : null,   // 实际用的 λ（观测 <15% 时为 0）
      pace_capped: paceCapped,                               // v8：观测窗不足半季且 pace>3×目标时被夹
      insufficient_data: insufficient,                       // 零实际：不给乐观结论、不参与告警
      // ── 数据修订护栏用（快照落库成独立列，见 forecastSnapshotService）──
      completed_actual_sum: round2(completedActualSum),      // 已完结季度实际之和
      year_target: round2(yearTarget),
      season_source: seas ? 'prev_year_actual' : 'none',
      season_ratios: seas ? Object.fromEntries(QUARTERS.map((q) => [q, Number(seasAdj(q).toFixed(3))])) : null,
      backtest: calib || null, // {mape_pct, samples}:历史预测准确率(样本≥3 才参与带宽校准)
      calibration: calibDirection,                           // widen / narrow / null
      unit_conflict: ctx.unitConflict || null,               // 同名指标跨部门单位不一致时的留痕
    },
    quarter_projection: QUARTERS.map((q) => ({
      quarter: q, value: round2(projByQ[q]),
      p25: getQuarterTimeProgress(q, year, now) >= 100 ? null : round2(Math.max(0, num(projByQ[q]) * (1 - (q === cq ? cqUnc : 0.18)))),
      p75: getQuarterTimeProgress(q, year, now) >= 100 ? null : round2(num(projByQ[q]) * (1 + (q === cq ? cqUnc : 0.18))),
      target: round2(num(perQ[q]?.target)),
      is_actual: getQuarterTimeProgress(q, year, now) >= 100, is_current: q === cq,
    })),
    // 置信上限：数据不足(零实际) → 一律 low；数据陈旧 ≥STALE_LOW_CONF_DAYS 天 → 本季/半年也压到 low。
    // 这里只降不升，避免「一条没录」或「两周没更新」的指标顶着「高置信」进周报。
    horizons: [
      { key: 'current_quarter', label: '本季度', ...band(closeQ, cqUnc), confidence: capConf(gradeConf(qProgress >= 1 ? 1 : qProgress, 1), confCeiling) },
      { key: 'next_quarter', label: '下季度', ...band(nextQ, 0.18), confidence: capConf('medium', confCeiling) },
      { key: 'half_year', label: '本半年度', ...band(halfTotal, half.includes(cq) ? cqUnc + 0.05 : 0.15), confidence: capConf(gradeConf(yearActualShare, futureQs), confCeiling) },
      { key: 'full_year', label: '本年度', ...band(yearTotal, yearUnc), confidence: capConf(gradeConf(yearActualShare, futureQs), confCeiling) },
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
  return { complete, actual: complete ? actual : null, target: complete ? target : null };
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
  // id/updated_at 是「观测口径」用的：收官公式要知道 actual 最后一次变化在哪天（见 projectIndicator v7）
  const rows = excludeArchived(
    await Kpi.findAll({ where: kpiWhere, attributes: ['id', 'indicator_name', 'quarter', 'unit', 'target', 'actual', 'dept_id', 'updated_at'], raw: true })
  );
  // 实际值最后一次变化的业务日（审计日志优先、updated_at 兜底；60s 缓存，失败不阻塞）
  let asOfMap = null;
  try { asOfMap = await require('./kpiHistoryService').getKpiActualAsOfMap(rows); }
  catch (e) { console.error('[经营预测] 观测口径读取失败，退回今天:', e.message); }
  // 上年同范围行：推导自动季节系数（同聚合口径，保证同尺度可比）
  const prevRows = await Kpi.findAll({
    where: { ...kpiWhere, year: year - 1 },
    attributes: ['indicator_name', 'quarter', 'unit', 'target', 'actual', 'dept_id'],
    raw: true,
  }).catch(() => []);
  const depts = await Department.findAll({ attributes: ['id', 'name'], raw: true });
  const deptName = new Map(depts.map((d) => [d.id, d.name]));

  const companyView = !params.deptFilter;
  const { byIndicator, byDeptInd, unitConflicts } = aggregateRows(rows, companyView, asOfMap);
  const prevAgg = aggregateRows(prevRows, companyView);

  // CPS 日流速模型（一次查询复用：CPS GMV 指标覆盖 + 公司级联动展示）。
  // 全量口径与 'CPS GMV' KPI 行一致；部门视图仅当该视图含 CPS GMV 行(记在运营组)时才需要。
  let cpsDaily = null;
  const needCps = companyView || rows.some((r) => r.indicator_name === 'CPS GMV');
  if (needCps) {
    try {
      const cf = await cpsForecastService.getForecast({});
      if (!cf.insufficient_data) cpsDaily = matchingCpsPeriods(cf, ctx);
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
  for (const [name, { unit, perQ, annual_coverage }] of byIndicator) {
    const proj = projectIndicator(name, unit, perQ, {
      ...ctx,
      prevPerQ: prevAgg.byIndicator.get(name)?.perQ || null,
      calib: calibMap.get(name) || null,
      unitConflict: unitConflicts.get(name) || null,
    });
    // CPS GMV：季度环比换成日流速模型（精度远高于环比外推）
    if (name === 'CPS GMV' && cpsDaily) applyCpsDailyOverride(proj, cpsDaily);
    if (year < now.getFullYear()) applyAnnualOutcome(proj, annual_coverage);
    indicators.push(proj);
  }
  const priorityName = (n) => (n === 'GMV' ? 0 : n === '净利润' ? 1 : 2);
  indicators.sort((x, y) => priorityName(x.name) - priorityName(y.name) || y._yearTotal - x._yearTotal);

  // 按部门分组：每个部门的各金额指标产值预测（同样启用季节系数与 CPS 日模型覆盖）
  const deptMap = new Map();
  for (const { dept_id, name, unit, perQ, annual_coverage } of byDeptInd.values()) {
    const proj = projectIndicator(name, unit, perQ, {
      ...ctx,
      prevPerQ: prevAgg.byDeptInd.get(`${dept_id}||${name}`)?.perQ || null,
      unitConflict: unitConflicts.get(name) || null,
    });
    if (name === 'CPS GMV' && cpsDaily) applyCpsDailyOverride(proj, cpsDaily);
    if (year < now.getFullYear()) applyAnnualOutcome(proj, annual_coverage);
    if (!deptMap.has(dept_id)) deptMap.set(dept_id, { dept_id, dept_name: deptName.get(dept_id) || `部门${dept_id}`, indicators: [], _total: 0 });
    const dg = deptMap.get(dept_id);
    dg.indicators.push({
      name, unit,
      current_quarter_close: proj.horizons[0].p50,
      full_year: proj.horizons[3].p50,
      confidence: proj.horizons[3].confidence,
      attainment_pct: proj.basis.attainment_pct,
      ...(proj.annual_outcome ? { annual_outcome: proj.annual_outcome } : {}),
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
    as_of: formatDateInTimeZone(now),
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
    normalizeFactors, historicalQoQ, currentQuarterOf, projectIndicator, normCdf, achieveProb, matchingCpsPeriods,
    seasonalRatios, aggregateRows, applyCpsDailyOverride, enrichGmvPath, annualCompleteness, applyAnnualOutcome,
    quarterProgressAt, quarterDays, capConf, dominantUnitOf,
    PACE_PRIOR, MIN_OBS_PROGRESS, ZERO_ACTUAL_PROGRESS, NARROW_MIN_SAMPLES,
  },
};
