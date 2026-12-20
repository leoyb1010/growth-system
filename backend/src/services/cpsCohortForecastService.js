/**
 * CPS 连包投流 · 月度队列（cohort）预测模型
 * ==================================================================
 * 为什么要有这一层（2026-09-03 预测能力审计一期）：
 *   现有 cpsForecastService 是「日流速」模型 —— 拿近 14/28 天的日均往前平推。
 *   它看不见连包生意最本质的一件事：**这个月的新签，决定的是往后每一个月的续费**。
 *   2026 年 8 月新签塌方 93%（支付通道风控），8 月的实收只掉了 20%（续费照收），
 *   日流速模型于是几乎无感；真正的窟窿在 9 月、10 月、11 月才逐月显形。
 *   队列模型把「签约月」当第一等公民，正是为了让这个滞后影响当月就能算出来。
 *
 * 模型（用户 2026-09-03 拍板口径，参数从数据滚算）：
 *   对渠道 c、签约月 m：
 *     N_m       = 当月新签订单数（当月至今实际 + 剩余天数按近 14 日均值补齐）
 *     keep_c    = 1 − 新签退款数/新签数（按渠道近 90 天滚算，实测 0.83–0.87）
 *     C_m       = N_m × keep_c                      —— 排退后存活的队列规模
 *     ARPU_new  = 新签金额/新签数（实测 49.9，**不再乘 0.8 二次折扣**）
 *     ARPU_ren  = 续费金额/续费数（实测 36.8–42.5）
 *     首月 GMV_m       = C_m × ARPU_new
 *     第 k 期续费单_m  = C_m × r^k        （r = 月留存；k=1,2,…，贡献 <0.5% 或 k>24 截断）
 *     第 k 期续费额_m  = 第 k 期续费单 × ARPU_ren
 *     月 GMV(M)        = 首月 GMV_M + Σ_{m<M} 第 (M−m) 期续费额
 *
 * ── 传承池（legacy pool）：这份代码里唯一一处「用户口径没写但必须有」的东西 ──
 *   库里日粒度数据只到 2026-05，月度汇总只到 2026-01，而这门生意 2026 年之前就在跑。
 *   8 月 23 万续费单里，只有约 12 万能被 2026 年的队列解释，另外 11 万来自看不见的老队列。
 *   若无视它，模型会把续费腰斩，预测系统性低估 25–40%（已回测）。
 *   处理方式：在「最后一个完整月」把差额作为传承池 L 记下来，之后同样按 r^k 衰减。
 *   代数上这等价于把队列求和写成递推 R_M = (R_{M−1} + C_{M−1}) × r —— 也就是说，
 *   它不是给模型加了一个自由参数，而是把求和的起点从「1 月」换成「有观测的那个月」。
 *
 * ── 售后退款 ──
 *   看板口径 actual_amount = 毛额 − 售后退款（cpsCalcService.buildDerivedFields 亲验：
 *   actual_count = 新签 + 续费 − 售后退款；新签/续费退款不进这一步）。
 *   为了让预测能和看板/日模型对齐，模型显式带一项按滚算比率的售后扣减，
 *   并同时输出不含该项的「用户净口径」total_gmv_net，两个口径都摆在明面上。
 *
 * 诚实规则：任何参数取不到就返回 null 并标注 source，绝不用拍脑袋的默认值冒充测量值；
 * 只有当调用方明确要求（allow_defaults）时才回落到经验默认，并在 params.source 里写明。
 */
const { Op, fn, col } = require('sequelize');
const { CpsDailyMetric, CpsRenewalCohort } = require('../models');
const cpsRetentionModel = require('./cpsRetentionModel');

/**
 * CPS 队列模型子版本号。
 * 全局 MODEL_VERSION 在 forecastSnapshotService（公司级预测）手里，CPS 一改模型就会
 * 切断公司级的 7 日对比，反之亦然 —— 所以 CPS 这边用独立子版本，随 model 一起进快照的
 * horizons_json。改动本文件的任何公式都必须 bump 它。
 */
// v1.1（2026-09-20）：季度/年度汇总显式使用asOf，不从首个预测月猜期间；月度公式不变。
const CPS_COHORT_MODEL_VERSION = 'cohort-v1.1';

const CALIB_MONTHS = 3;          // 参数滚算窗口（月）：3 个月 ≈ 90 天
const ARPU_MONTHS = 1;           // ARPU 单独用最近 1 个月：续费 ARPU 有明显上行漂移，长窗口会系统性低估
const HORIZON_MONTHS = 6;        // 默认往前看 6 个月
const MAX_PERIODS = 24;          // 单个队列最多算 24 期
const TAIL_CUTOFF = 0.005;       // 某期贡献低于队列规模的 0.5% 即截断
const NEWSIGN_TAIL_DAYS = 14;    // 当月剩余天数按近 14 日均值补齐
const MIN_POOL_RATIOS = 2;       // 池递推法估留存至少要 2 个可用环比
const MIN_CALIB_DAYS = 20;       // 参数校准只用「按日上报」的月份：1–4 月是整月汇总行（day_count=1），口径与日报不同，混进来会把 keep/留存/区间一起带偏
const RETENTION_MIN = 0.3;
const RETENTION_MAX = 0.99;

// 经验默认值（仅在 allow_defaults 时启用，且必定在 params.source 里标成 'default'）
const DEFAULTS = { keep: 0.83, arpu_new: 49.9, arpu_ren: 39.5, retention: 0.72 };

/* ============================ 小工具 ============================ */
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round2 = (v) => Number(num(v).toFixed(2));
const round4 = (v) => Number(num(v).toFixed(4));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** 'YYYY-MM-DD' / Date → 'YYYY-MM'。方言安全：sqlite 给字符串，Postgres 可能给 Date。 */
function monthOf(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}`;
  }
  return String(value).slice(0, 7);
}
function addMonths(month, k) {
  const [y, m] = String(month).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + k, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
function monthDiff(from, to) {
  const [y1, m1] = String(from).split('-').map(Number);
  const [y2, m2] = String(to).split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}
function daysInMonth(month) {
  const [y, m] = String(month).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
function monthStart(month) { return `${month}-01`; }
function monthEnd(month) { return `${month}-${String(daysInMonth(month)).padStart(2, '0')}`; }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
function isDateStr(v) { return typeof v === 'string' && DATE_RE.test(v); }
function isMonthStr(v) { return typeof v === 'string' && MONTH_RE.test(v); }

/**
 * 正整数 id 守卫。`Number('abc')` 得 NaN，直接进 where 会让 SQLite 报
 * 「no such column: NaN」→ 整个接口 500。非正整数一律丢弃。
 */
function parseIds(value) {
  if (value === undefined || value === null || value === '') return [];
  const arr = Array.isArray(value) ? value : String(value).split(',');
  const out = [];
  for (const raw of arr) {
    const n = Number(String(raw).trim());
    if (Number.isInteger(n) && n > 0) out.push(n);
  }
  return out;
}

/** 样本标准误：用「逐月估计值」的样本标准差 / √n。
 *  不用二项标准误 —— keep 的分母是十几万单，二项 SE ≈ 0.001，会给出假精确的区间；
 *  真正的不确定性来自月与月之间的漂移，所以按月度估计的离散度来量。 */
function standardError(values, floorRel = 0.01, base = null) {
  const arr = values.filter((v) => Number.isFinite(v));
  if (arr.length < 2) return Math.abs(num(base)) * floorRel;
  const mean = arr.reduce((s, v) => s + v, 0) / arr.length;
  const variance = arr.reduce((s, v) => s + (v - mean) ** 2, 0) / (arr.length - 1);
  const se = Math.sqrt(variance / arr.length);
  return Math.max(se, Math.abs(num(base ?? mean)) * floorRel);
}
function median(values) {
  const arr = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!arr.length) return null;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

/* ====================== 参数校准（纯函数） ====================== */

/**
 * 池递推法估月留存。
 *   队列求和 Σ_{m<M} C_m r^(M−m) 恒等于递推 R_M = (R_{M−1} + C_{M−1}) × r，
 *   于是 r̂_M = R_M / (R_{M−1} + C_{M−1}) —— 直接由「上月续费单 + 上月存活新签」
 *   推出本月续费单，不需要任何关于 2026 年之前老队列的假设。
 *
 * 这是本模型里唯一一个直接测量「队列是否活到下一期」的估计量。退款口径
 * （cpsRetentionModel）测的是「这一期扣费有没有被退」，两者不是同一件事：
 * 一笔被退的续费，下个月照样可能扣成功。回测显示池递推口径的 MAPE 约为退款口径的一半。
 *
 * @param {Array} months 升序月度行 [{month, new_sign_count, new_refund_count, renewal_count}]
 * @returns {{value:number|null, samples:number[], source:string}}
 */
/**
 * 由「生命周期倍数」反解月留存：倍数 M = (A_new + A_ren·r/(1−r)) / A_new。
 * 用户口径里的 3.2 倍是**含首月**的总产出，所以不能直接写成 1−1/3.2 ——
 * 那样会忽略首单与续费单价不同（49.9 vs 39.5），把 r 算低约 5 个点。
 */
function businessPriorRetention(arpuNew, arpuRen, multiple) {
  const an = Number(arpuNew), ar = Number(arpuRen), m = Number(multiple);
  if (!(an > 0) || !(ar > 0) || !(m > 1)) return null;
  const x = (m * an - an) / ar;      // = r/(1−r)
  return x / (1 + x);
}

function retentionFromPoolRecursion(months) {
  const samples = [];
  for (let i = 1; i < months.length; i++) {
    const prev = months[i - 1];
    const cur = months[i];
    // 必须是相邻月，跨月缺口会让递推失真
    if (monthDiff(prev.month, cur.month) !== 1) continue;
    const keepPrev = prev.new_sign_count > 0
      ? clamp(1 - prev.new_refund_count / prev.new_sign_count, 0, 1) : 0;
    const denom = prev.renewal_count + prev.new_sign_count * keepPrev;
    if (!(denom > 0) || !(cur.renewal_count > 0)) continue;
    const r = cur.renewal_count / denom;
    if (!Number.isFinite(r) || r <= 0 || r > 1) continue;     // >1 = 池子自己变大，只能是补录/口径变更，剔除而不是夹到 0.99
    samples.push(Number(r.toFixed(4)));
  }
  if (samples.length < MIN_POOL_RATIOS) return { value: null, samples, source: 'pool_recursion' };
  const med = median(samples.slice(-4));   // 只用最近 4 个环比，取中位数抗单月补录
  return { value: clamp(med, RETENTION_MIN, RETENTION_MAX), samples, source: 'pool_recursion' };
}

/**
 * 从月度历史滚算三参数 + 留存 + 售后率。
 * @param {Array}  months  升序月度行（含锚点月，锚点月可能不完整）
 * @param {object} opts    { anchor_month, window, arpu_window, overrides, allow_defaults, refund_retention }
 */
function calibrateParams(months, opts = {}) {
  const anchor = opts.anchor_month || (months.length ? months[months.length - 1].month : null);
  const win = opts.window || CALIB_MONTHS;
  const arpuWin = opts.arpu_window || ARPU_MONTHS;
  const overrides = opts.overrides || {};

  // 参数窗口只用**完整月**：锚点月是半个月，把它算进 keep/ARPU 会被月初结构带偏。
  const complete = months
    .filter((m) => m.month !== anchor || opts.anchor_complete)
    // 汇总月（day_count 很小）只留在历史展示里，不进参数窗口（2026-09-03 复审 M5）
    .filter((m) => m.day_count == null || m.day_count >= MIN_CALIB_DAYS);
  const tail = (n) => complete.slice(-Math.max(1, n));

  const sum = (rows, key) => rows.reduce((s, r) => s + num(r[key]), 0);
  const winRows = tail(win);
  const arpuRows = tail(arpuWin);

  const ns = sum(winRows, 'new_sign_count');
  const nr = sum(winRows, 'new_refund_count');
  const aNs = sum(arpuRows, 'new_sign_count');
  const aNsa = sum(arpuRows, 'new_sign_amount');
  const aRc = sum(arpuRows, 'renewal_count');
  const aRa = sum(arpuRows, 'renewal_amount');
  const asrRows = arpuRows;
  const asr = sum(asrRows, 'after_sale_refund_count');
  const asrBase = sum(asrRows, 'new_sign_count') + sum(asrRows, 'renewal_count');

  const measured = {
    keep: ns > 0 ? clamp(1 - nr / ns, 0, 1) : null,
    arpu_new: aNs > 0 ? aNsa / aNs : null,
    arpu_ren: aRc > 0 ? aRa / aRc : null,
    after_sale_rate: asrBase > 0 ? clamp(asr / asrBase, 0, 1) : null,
    // 续费退款率（金额口径）：净口径线要扣它，历史行就是这么扣的（actual − 新签退款 − 续费退款）
    renewal_refund_rate: aRa > 0 ? clamp(sum(arpuRows, 'renewal_refund_amount') / aRa, 0, 1) : null,
  };

  const pool = retentionFromPoolRecursion(complete);
  const refund = Number.isFinite(opts.refund_retention) ? opts.refund_retention : null;

  // 默认口径：两个估计取**保守的那个**（2026-09-03 主控定）。
  //
  // 两种估计测的不是同一件事：
  //   · 池递推 R_M = (R_{M-1}+C_{M-1})·r —— 直接测「队列有没有活到下个月」，
  //     是队列模型结构上正确的量，实测 0.80–0.86（中位 0.844 → 生命周期 5.3×）。
  //   · 退款口径 —— 测「这一期扣费有没有被退」，漏掉了解约与静默不续，
  //     实测 0.756–0.778（0.765 → 3.58×）。
  //
  // 为什么不直接用回测更好的池递推：它的 4.8% MAPE 来自 5–8 月，而那段时间
  // 新签量大且平稳，**窗口里没有任何一次结构突变**。8 月新签塌方 93% 才是
  // 真正会区分两种口径的场景，而它的后果要到 9–10 月才显形——现在的回测分数
  // 证明不了它在断档后仍然成立。
  //
  // 另一个交叉验证：用户自己的业务口径是「生命周期 3.2 倍」，按实测
  // ARPU（新签 49.9 / 续费 39.5）反解出 r ≈ 0.735，与退款口径的 3.58× 同一量级，
  // 与池递推的 5.28× 差了近一倍。两个独立来源都指向偏低的那个。
  //
  // 这次升级的起因，正是旧模型把 Q4 高估了 600–700 万而没人发现。
  // 参数还分不出胜负时，预测应当选保守的一侧——高估的代价是决策失误，
  // 低估的代价只是惊喜。两个候选值都在 retention_candidates 里，前端一格可覆盖。
  // 9–10 月数据到位后用回测重新判定（届时窗口里就有那次断档了）。
  let retention = null;
  let retentionSource = null;
  if (pool.value != null && refund != null) {
    const conservative = Math.min(pool.value, refund);
    retention = conservative;
    retentionSource = conservative === refund ? 'refund_adjusted_conservative' : 'pool_recursion_conservative';
  } else if (pool.value != null) {
    retention = pool.value; retentionSource = 'pool_recursion';
  } else if (refund != null) {
    retention = refund; retentionSource = 'refund_adjusted';
  }

  // 逐月估计值 → 标准误（区间用）
  const monthlyKeep = complete
    .filter((m) => m.new_sign_count > 0)
    .map((m) => clamp(1 - m.new_refund_count / m.new_sign_count, 0, 1));

  const overridden = [];
  const defaulted = [];
  const pick = (key, value) => {
    const ov = overrides[key];
    if (ov !== undefined && ov !== null && ov !== '' && Number.isFinite(Number(ov))) {
      overridden.push(key);
      return Number(ov);
    }
    if (value != null) return value;
    if (opts.allow_defaults && DEFAULTS[key] !== undefined) { defaulted.push(key); return DEFAULTS[key]; }
    return null;
  };

  const keep = pick('keep', measured.keep);
  const arpuNew = pick('arpu_new', measured.arpu_new);
  const arpuRen = pick('arpu_ren', measured.arpu_ren);
  const r = pick('retention', retention);
  const afterSaleRate = pick('after_sale_rate', measured.after_sale_rate);
  const renRefundRate = pick('renewal_refund_rate', measured.renewal_refund_rate);

  return {
    keep: keep == null ? null : round4(clamp(keep, 0, 1)),
    arpu_new: arpuNew == null ? null : round2(Math.max(0, arpuNew)),
    arpu_ren: arpuRen == null ? null : round2(Math.max(0, arpuRen)),
    retention: r == null ? null : round4(clamp(r, RETENTION_MIN, RETENTION_MAX)),
    after_sale_rate: afterSaleRate == null ? null : round4(clamp(afterSaleRate, 0, 1)),
    renewal_refund_rate: renRefundRate == null ? null : round4(clamp(renRefundRate, 0, 1)),
    // 区间用的标准误（逐月离散度）
    se_keep: round4(standardError(monthlyKeep, 0.01, keep)),
    // 区间必须盖住两个留存候选的分歧：点估计取了保守一侧，但 pool 与 refund 之差
    //（生命周期 5.3× vs 4.2×）才是当前最大的不确定源，只用 pool 样本离散度会把带画得比真实把握窄
    se_retention: round4(Math.max(
      standardError(pool.samples.slice(-4), 0.015, r),
      (pool.value != null && refund != null) ? Math.abs(pool.value - refund) / 2 : 0,
    )),
    // 口径透明化：拍的经验值不能冒充实测（渠道/产品切片上数据薄，回落默认值是常态）
    source: overridden.length ? 'override' : (defaulted.length ? 'calibrated_with_defaults' : 'calibrated'),
    overrides_applied: overridden,
    defaults_applied: defaulted,
    retention_source: overridden.includes('retention') ? 'override' : (retentionSource || 'unknown'),
    retention_candidates: {
      // 业务先验：用户给的「生命周期 3.2 倍」按实测 ARPU 反解出的 r，
      // 与两个数据估计并排，方便判断分歧有多大
      business_prior_3_2x: round4(businessPriorRetention(arpuNew, arpuRen, 3.2)),
      pool_recursion: pool.value,
      pool_samples: pool.samples.slice(-6),
      refund_adjusted: refund,
    },
    lifetime_months: r != null && r < 1 ? round2(1 / (1 - r)) : null,
    window_months: winRows.map((m) => m.month),
    arpu_window_months: arpuRows.map((m) => m.month),
    measured,
  };
}

/* ====================== 队列曲线（真实 vs 几何） ====================== */

/**
 * 第 k 期的存活比例 r_k。
 *  · 真实队列数据优先：cps_renewal_cohorts 有该 cohort_month 的行时，用 paid_count/队列规模；
 *    观测期之外按该队列自己的末期环比外推（拿不到就退回全局 r）。
 *  · 无真实数据时用几何 r^k —— 这是用户拍板的形态（不是 3 个月断崖）。
 */
function survivalAt(k, r, curve) {
  if (curve && curve.periods && curve.periods.size) {
    if (curve.periods.has(k)) return curve.periods.get(k);
    const maxK = curve.max_period;
    if (k > maxK && curve.periods.has(maxK)) {
      const tailR = curve.tail_ratio != null ? curve.tail_ratio : r;
      return curve.periods.get(maxK) * Math.pow(tailR, k - maxK);
    }
  }
  return Math.pow(r, k);
}

/** 把 cps_renewal_cohorts 的行整理成 { 'YYYY-MM': {periods:Map, max_period, tail_ratio} } */
function buildCohortCurves(rows, cohortSizeOf) {
  const byMonth = new Map();
  for (const row of rows) {
    const m = String(row.cohort_month || '').slice(0, 7);
    if (!MONTH_RE.test(m)) continue;
    const k = Number(row.period_no);
    if (!Number.isInteger(k) || k < 1 || k > MAX_PERIODS) continue;
    // paid_count = 0 是有效观测（该期真实零续费），必须留在曲线里；
    // 旧实现 `!(paid > 0)` 把它当缺失丢弃，survivalAt 会回退成几何 r^k，把已观测到的零续费洗成正常留存。
    // 只有 paid_count 缺失/非法（null / 空 / 非数字 / 负数）才跳过（不能走 num()，它把 null 变 0）。
    const rawPaid = row.paid_count;
    if (rawPaid === null || rawPaid === undefined || rawPaid === '') continue;
    const paid = Number(rawPaid);
    if (!Number.isFinite(paid) || paid < 0) continue;
    const acc = byMonth.get(m) || new Map();
    acc.set(k, (acc.get(k) || 0) + paid);
    byMonth.set(m, acc);
  }
  const out = {};
  for (const [m, paidByK] of byMonth.entries()) {
    const size = cohortSizeOf(m);
    if (!(size > 0)) continue;
    const periods = new Map();
    for (const [k, paid] of paidByK.entries()) periods.set(k, paid / size);
    const ks = [...periods.keys()].sort((a, b) => a - b);
    const maxK = ks[ks.length - 1];
    const tailRatio = ks.length >= 2 && periods.get(ks[ks.length - 2]) > 0
      ? clamp(periods.get(maxK) / periods.get(ks[ks.length - 2]), RETENTION_MIN, 1)
      : null;
    out[m] = { periods, max_period: maxK, tail_ratio: tailRatio, observed_periods: ks };
  }
  return out;
}

/* ====================== 月度投影（纯函数） ====================== */

/**
 * 逐月推演。
 * @param {object} input
 *   history        升序完整月历史 [{month, new_sign_count, new_refund_count, renewal_count, ..., actual_amount}]
 *   anchor_month   锚点月（可能不完整）
 *   anchor_partial { elapsed_days, actual:{...} } 锚点月至今实际；null 表示锚点月是完整月
 *   params         calibrateParams 的输出
 *   horizon_months 未来月数
 *   new_sign_plan  { 'YYYY-MM': N } 人工指定/情景改写的新签
 *   curves         buildCohortCurves 的输出
 * @returns {Array} monthly[]
 */
function projectMonthly(input) {
  const {
    history, anchor_month: anchorMonth, anchor_partial: anchorPartial,
    params, horizon_months: horizon = HORIZON_MONTHS,
    new_sign_plan: plan = {}, curves = {}, newsign_daily_tail = 0,
  } = input;

  const r = params.retention;
  const keep = params.keep;
  const arpuNew = params.arpu_new;
  const arpuRen = params.arpu_ren;
  const asRate = params.after_sale_rate || 0;
  const renRefundRate = params.renewal_refund_rate || 0;

  const byMonth = new Map(history.map((h) => [h.month, h]));
  const completeMonths = history.map((h) => h.month);
  const lastComplete = completeMonths.length ? completeMonths[completeMonths.length - 1] : null;

  const out = [];

  // ── 1) 已完结月：一律报实际，不报模型 ──
  for (const h of history) {
    // 首月/续费净额按毛额占比分摊售后扣减，两者之和 === actual_amount（与日模型同一口径）
    const gross = num(h.new_sign_amount) + num(h.renewal_amount);
    const ded = Math.max(0, gross - num(h.actual_amount));
    const newShare = gross > 0 ? num(h.new_sign_amount) / gross : 0.5;
    out.push({
      month: h.month,
      is_actual: true,
      is_partial: false,
      new_sign_count: Math.round(num(h.new_sign_count)),
      surviving_cohort: Math.round(num(h.new_sign_count) * (num(h.new_sign_count) > 0
        ? 1 - num(h.new_refund_count) / num(h.new_sign_count) : 0)),
      renewal_count: Math.round(num(h.renewal_count)),
      first_month_gmv: round2(num(h.new_sign_amount) - ded * newShare),
      renewal_gmv: round2(num(h.renewal_amount) - ded * (1 - newShare)),
      after_sale_deduction: round2(ded),
      total_gmv: round2(num(h.actual_amount)),
      total_gmv_net: round2(num(h.actual_amount) - num(h.new_refund_amount) - num(h.renewal_refund_amount)),
      cohorts_contributing: null,
      p25: round2(num(h.actual_amount)),
      p75: round2(num(h.actual_amount)),
    });
  }

  if (r == null || keep == null || arpuNew == null || arpuRen == null || !lastComplete) {
    return out;   // 参数不全 → 只给历史，不编造未来
  }

  // ── 2) 递推起点：最后一个完整月的实际续费单 + 存活新签 ──
  //    这一步就是「传承池」：把 2026 年之前那些看不见的老队列，用观测值一次性接住。
  const observedPool = num(byMonth.get(lastComplete).renewal_count);
  const keepOf = (h) => (num(h.new_sign_count) > 0
    ? clamp(1 - num(h.new_refund_count) / num(h.new_sign_count), 0, 1) : keep);

  // 已知队列（用于「第 k 期贡献」明细与真实曲线替换）
  const knownCohorts = history.map((h) => ({
    month: h.month,
    size: num(h.new_sign_count) * keepOf(h),
  }));
  // 传承池 = 观测续费单 − 已知队列在该月的贡献（可能为负，取 0）
  const knownAt = (target, extra = []) => {
    let s = 0;
    for (const c of knownCohorts.concat(extra)) {
      const k = monthDiff(c.month, target);
      if (k < 1 || k > MAX_PERIODS) continue;
      const share = survivalAt(k, r, curves[c.month]);
      if (share < TAIL_CUTOFF) continue;
      s += c.size * share;
    }
    return s;
  };
  const legacyBase = Math.max(0, observedPool - knownAt(lastComplete));

  const projected = [];      // 预测月产生的新队列
  const monthsToRun = [];
  if (anchorPartial) monthsToRun.push({ month: anchorMonth, partial: true });
  const firstFuture = anchorPartial ? addMonths(anchorMonth, 1) : addMonths(lastComplete, 1);
  for (let i = 0; i < horizon; i++) monthsToRun.push({ month: addMonths(firstFuture, i), partial: false });

  for (const step of monthsToRun) {
    const M = step.month;
    const dim = daysInMonth(M);

    // 新签：优先人工/情景计划；锚点月按「至今实际 + 剩余天数 × 近 14 日均值」补齐；
    // 其余未来月默认沿用锚点月的水平（没有别的信息时，平推是最不自作主张的假设）
    let N;
    if (plan[M] !== undefined && Number.isFinite(Number(plan[M]))) {
      N = Math.max(0, Number(plan[M]));
    } else if (step.partial && anchorPartial) {
      const elapsed = anchorPartial.elapsed_days;
      N = num(anchorPartial.actual.new_sign_count) + Math.max(0, dim - elapsed) * newsign_daily_tail;
    } else {
      const prev = out.length ? out[out.length - 1] : null;
      N = prev ? num(prev.new_sign_count) : newsign_daily_tail * dim;
    }
    const C = N * keep;

    // 续费单：递推（等价于队列求和 + 传承池按 r 衰减）
    const kFromAnchor = monthDiff(lastComplete, M);
    const legacy = legacyBase * Math.pow(r, kFromAnchor);
    const renewalUnits = knownAt(M, projected) + legacy;

    const firstGmv = C * arpuNew;
    const renewalGmv = renewalUnits * arpuRen;
    const blendArpu = (N + renewalUnits) > 0
      ? (N * arpuNew + renewalUnits * arpuRen) / (N + renewalUnits) : arpuRen;
    const afterSale = (N + renewalUnits) * asRate * blendArpu;

    // 看板口径 total_gmv 必须与历史行同式（2026-09-03 复审 M1）：actual_amount = 毛额 − 售后退款，
    // **不扣**新签排退与续费退款（生产 8 月核对：毛额−实收 2,181,028 ≈ 售后 50,952 单×客单价；
    // 新签退款 31,491、续费退款 261,970 都没扣）。所以看板线的首月用 N×ARPU（毛），
    // 而不是用户口径的 C×ARPU（排退后）——否则预测段系统性比历史段低 5–7%，锚点处一个台阶。
    // 净口径 total_gmv_net = 看板 − 新签退款 − 续费退款，与历史行同式；first_month_gmv 仍是用户口径（排退后）。
    const firstGross = N * arpuNew;
    const renewalRefund = renewalGmv * renRefundRate;
    let totalBoard = firstGross + renewalGmv - afterSale;
    let totalNet = totalBoard - (firstGross - firstGmv) - renewalRefund;
    let actualToDate = null;
    // 三个分项（首月 / 续费 / 售后扣减）默认就是整月模型值；锚点月按下面的比例折算
    let firstOut = firstGmv; let renewalOut = renewalGmv; let afterSaleOut = afterSale;

    if (step.partial && anchorPartial) {
      // 锚点月 = 已落袋 + 剩余天数按整月模型等比切分
      const remainShare = Math.max(0, (dim - anchorPartial.elapsed_days) / dim);
      actualToDate = round2(num(anchorPartial.actual.actual_amount));
      totalBoard = actualToDate + totalBoard * remainShare;
      totalNet = num(anchorPartial.actual.actual_amount)
        - num(anchorPartial.actual.new_refund_amount) - num(anchorPartial.actual.renewal_refund_amount)
        + totalNet * remainShare;
      // 分项与合计同口径（2026-09-04 L3）：total_gmv 已按剩余天数折算，而三个分项此前仍是整月值，
      // 明细加起来比合计还大。把整月模型的分项按同一比例 k 缩放到这一行的合计上，
      // 保证 first + renewal − after_sale = total_gmv（±0.01）；各分项相对占比不变。
      const rowTotal = round2(Math.max(0, totalBoard));
      const modelSum = firstGmv + renewalGmv - afterSale;
      if (modelSum > 0 && rowTotal > 0) {
        const k = rowTotal / modelSum;
        firstOut = round2(firstGmv * k);
        afterSaleOut = round2(afterSale * k);
        // 第三项由已四舍五入的两项反推，恒等式在分位上精确成立（四项各自四舍五入最多差 0.02）
        renewalOut = Math.max(0, round2(rowTotal - firstOut + afterSaleOut));
      } else if (rowTotal === 0) {
        firstOut = 0; renewalOut = 0; afterSaleOut = 0;
      }
    }

    // 「第 k 期」贡献明细：让「9 月缺的是 8 月队列的第 1 期」这句话可被点开验证
    const contributions = knownCohorts.concat(projected)
      .map((c) => ({ cohort_month: c.month, period_no: monthDiff(c.month, M) }))
      .filter((c) => c.period_no >= 1 && c.period_no <= MAX_PERIODS)
      .map((c) => {
        const size = knownCohorts.concat(projected).find((x) => x.month === c.cohort_month).size;
        const share = survivalAt(c.period_no, r, curves[c.cohort_month]);
        return { ...c, units: Math.round(size * share), gmv: round2(size * share * arpuRen), curve: curves[c.cohort_month] ? 'actual' : 'geometric' };
      })
      .filter((c) => c.units > 0)
      .sort((a, b) => b.gmv - a.gmv);

    out.push({
      month: M,
      is_actual: false,
      is_partial: !!step.partial,
      actual_to_date: actualToDate,
      new_sign_count: Math.round(N),
      surviving_cohort: Math.round(C),
      renewal_count: Math.round(renewalUnits),
      legacy_renewal_count: Math.round(legacy),
      first_month_gmv: round2(firstOut),
      renewal_gmv: round2(renewalOut),
      after_sale_deduction: round2(afterSaleOut),
      total_gmv: round2(Math.max(0, totalBoard)),
      total_gmv_net: round2(Math.max(0, totalNet)),
      cohorts_contributing: contributions.length,
      cohort_top: contributions.slice(0, 6),
      p25: null,
      p75: null,
    });

    projected.push({ month: M, size: C });
  }

  return out;
}

/**
 * 区间：对 keep 与 r 各 ±1 个标准误重算，取四个角的 min/max。
 * 不是拍脑袋的常数带 —— 输出里 interval_source = 'param_sensitivity' 就是这个意思。
 */
function attachSensitivityBand(base, input) {
  const { params } = input;
  if (params.retention == null || params.keep == null) return base;
  const corners = [];
  for (const dk of [-1, 1]) {
    for (const dr of [-1, 1]) {
      const p = {
        ...params,
        keep: clamp(params.keep + dk * params.se_keep, 0.01, 1),
        retention: clamp(params.retention + dr * params.se_retention, RETENTION_MIN, RETENTION_MAX),
      };
      corners.push(projectMonthly({ ...input, params: p }));
    }
  }
  return base.map((row, i) => {
    if (row.is_actual) return row;
    const vals = corners.map((c) => (c[i] ? c[i].total_gmv : row.total_gmv));
    return { ...row, p25: round2(Math.min(...vals)), p75: round2(Math.max(...vals)) };
  });
}

/* ====================== 队列断档检测（纯函数） ====================== */

/**
 * 当月排退后新签相对前 3 个月均值下滑 ≥ threshold 时，算出未来 1/2/3 个月的续费额跌幅。
 * 说的是**队列断档的滞后影响**，不是当月实收下滑 —— 当月实收往往还好看，
 * 因为收的是过去几个月队列的续费。2026 年 8 月就是这样：新签 −93%，实收只 −20%。
 *
 * @returns {object|null} null = 未触发
 */
function evaluateCohortGap({ monthly, params, anchor_month: anchorMonth, threshold = 0.4, min_baseline = 1000 }) {
  const rows = monthly || [];
  const anchorRow = rows.find((m) => m.month === anchorMonth);
  if (!anchorRow) return null;
  const prior = rows.filter((m) => m.is_actual && m.month < anchorMonth).slice(-3);
  if (prior.length < 3) return null;

  const baseline = prior.reduce((s, m) => s + num(m.surviving_cohort), 0) / prior.length;
  if (!(baseline >= min_baseline)) return null;
  const current = num(anchorRow.surviving_cohort);
  const drop = (baseline - current) / baseline;
  if (!(drop >= threshold)) return null;

  // 反事实：把锚点月新签拉回前 3 月均值，看未来三个月续费额差多少
  const future = rows.filter((m) => !m.is_actual && m.month > anchorMonth).slice(0, 3);
  const impacts = future.map((m, i) => {
    // 断档只影响「锚点队列的第 i+1 期」及其后续；缺口 = (基准队列 − 实际队列) × r^k
    const k = monthDiff(anchorMonth, m.month);
    const lostUnits = (baseline - current) * Math.pow(params.retention, k);
    const lostGmv = lostUnits * params.arpu_ren;
    const counterfactual = num(m.renewal_gmv) + lostGmv;
    return {
      month: m.month,
      horizon: k,
      renewal_gmv: round2(m.renewal_gmv),
      counterfactual_renewal_gmv: round2(counterfactual),
      lost_gmv: round2(lostGmv),
      drop_pct: counterfactual > 0 ? Number(((-lostGmv / counterfactual) * 100).toFixed(1)) : null,
    };
  });

  const worst = impacts.reduce((a, b) => (Math.abs(num(b.drop_pct)) > Math.abs(num(a?.drop_pct)) ? b : a), impacts[0]);
  return {
    anchor_month: anchorMonth,
    baseline_cohort: Math.round(baseline),
    current_cohort: Math.round(current),
    drop_pct: Number((drop * 100).toFixed(1)),
    level: drop >= 0.7 ? 'critical' : 'warning',
    impacts,
    worst_drop_pct: worst ? worst.drop_pct : null,
    retention: params.retention,
    arpu_ren: params.arpu_ren,
  };
}

/* ====================== 情景：支付通道风控暂停 → 恢复 ====================== */

/**
 * 2026-08 新签塌方的根因是支付通道风控。What-if 必须能表达「暂停 N 个月 → 按比例恢复 → 爬坡回满」。
 * 归一化 + 边界裁剪，非法值一律回退到「无情景」。
 */
function normalizeScenario(raw = {}, anchorMonth) {
  const s = raw || {};
  const pauseFrom = isMonthStr(s.pause_from) ? s.pause_from : null;
  if (!pauseFrom) return null;
  const pauseMonths = Number.isFinite(Number(s.pause_months)) ? clamp(Math.round(Number(s.pause_months)), 0, 24) : 1;
  return {
    pause_from: pauseFrom,
    pause_months: pauseMonths,
    pause_ratio: Number.isFinite(Number(s.pause_ratio)) ? clamp(Number(s.pause_ratio), 0, 1) : 0,
    resume_ratio: Number.isFinite(Number(s.resume_ratio)) ? clamp(Number(s.resume_ratio), 0, 3) : 1,
    resume_ramp_months: Number.isFinite(Number(s.resume_ramp_months)) ? clamp(Math.round(Number(s.resume_ramp_months)), 0, 12) : 0,
    anchor_month: anchorMonth,
  };
}

/** 情景下某月的新签系数 */
function scenarioFactor(scenario, month) {
  if (!scenario) return 1;
  const k = monthDiff(scenario.pause_from, month);
  if (k < 0) return 1;
  if (k < scenario.pause_months) return scenario.pause_ratio;
  const since = k - scenario.pause_months;            // 恢复后的第 0,1,2… 个月
  if (scenario.resume_ramp_months <= 0) return scenario.resume_ratio;
  if (since >= scenario.resume_ramp_months) return 1;
  const t = (since + 1) / (scenario.resume_ramp_months + 1);
  return scenario.resume_ratio + (1 - scenario.resume_ratio) * t;
}

/* ====================== 取数 ====================== */

function buildWhere(filters, start, end) {
  const where = { deleted_at: null };
  if (start && end) where.stat_date = { [Op.between]: [start, end] };
  else if (end) where.stat_date = { [Op.lte]: end };
  const ch = parseIds(filters.channel_ids);
  const pr = parseIds(filters.product_ids);
  const pay = parseIds(filters.pay_channel_ids);
  if (ch.length) where.channel_id = { [Op.in]: ch };
  if (pr.length) where.product_id = { [Op.in]: pr };
  if (pay.length) where.pay_channel_id = { [Op.in]: pay };
  return where;
}

const SUM_FIELDS = [
  'new_sign_count', 'new_refund_count', 'new_terminate_count', 'renewal_count',
  'renewal_refund_count', 'after_sale_refund_count',
  'new_sign_amount', 'new_refund_amount', 'renewal_amount', 'renewal_refund_amount', 'actual_amount',
];

/** 按月聚合。SQLite/Postgres 都用 substr(stat_date,1,7)，方言差异在这层被吃掉。 */
async function loadMonthlyHistory(filters, endDate) {
  const rows = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: buildWhere(filters, null, endDate),
    attributes: [
      'stat_date',
      ...SUM_FIELDS.map((f) => [fn('COALESCE', fn('SUM', col(f)), 0), f]),
      [fn('COUNT', fn('DISTINCT', col('stat_date'))), 'day_count'],
    ],
    group: ['stat_date'],
    order: [['stat_date', 'ASC']],
    raw: true,
  });
  const byMonth = new Map();
  for (const r of rows) {
    const m = monthOf(r.stat_date);
    if (!m) continue;
    const acc = byMonth.get(m) || { month: m, day_count: 0, ...Object.fromEntries(SUM_FIELDS.map((f) => [f, 0])) };
    for (const f of SUM_FIELDS) acc[f] += num(r[f]);
    acc.day_count += 1;
    byMonth.set(m, acc);
  }
  return Array.from(byMonth.values()).sort((a, b) => a.month.localeCompare(b.month));
}

/** 近 N 天新签日均（用于把锚点月补齐到整月） */
async function loadNewSignTail(filters, asOf, days = NEWSIGN_TAIL_DAYS) {
  const start = (() => {
    const d = new Date(`${asOf}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - days + 1);
    return d.toISOString().slice(0, 10);
  })();
  const rows = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: buildWhere(filters, start, asOf),
    attributes: ['stat_date', [fn('COALESCE', fn('SUM', col('new_sign_count')), 0), 'n']],
    group: ['stat_date'], raw: true,
  });
  if (!rows.length) return 0;
  const total = rows.reduce((s, r) => s + num(r.n), 0);
  return total / days;   // 缺报日按 0 计：宁可低估新签，也不要把断供当成好消息
}

/**
 * 支付通道覆盖率 + 分通道参数。
 *
 * 2026 年 8 月新签塌方的根因是**支付通道风控**，而 cps_daily_metrics.pay_channel_id
 * 生产全为 NULL —— 也就是说，这个根因维度在系统里根本不存在，同样的事再来一次
 * 还是看不见。这里把覆盖率算出来摆在参数行里：0% 就该显示 0%，而不是安静地不显示。
 * 数据补齐后 by_pay_channel 会自动有内容，队列模型也能直接按通道分组跑。
 */
async function loadPayChannelCoverage(filters, start, end) {
  const rows = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: buildWhere(filters, start, end),
    attributes: [
      [fn('COUNT', col('id')), 'total'],
      [fn('COUNT', col('pay_channel_id')), 'tagged'],
    ],
    raw: true,
  });
  const total = num(rows[0]?.total);
  const tagged = num(rows[0]?.tagged);
  return { rows: total, tagged, pct: total > 0 ? Number(((tagged / total) * 100).toFixed(1)) : 0 };
}

async function loadPayChannelParams(filters, start, end) {
  const rows = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: { ...buildWhere(filters, start, end), pay_channel_id: { [Op.ne]: null } },
    attributes: [
      'pay_channel_id',
      ...['new_sign_count', 'new_refund_count', 'new_sign_amount', 'renewal_count', 'renewal_amount']
        .map((f) => [fn('COALESCE', fn('SUM', col(f)), 0), f]),
    ],
    group: ['pay_channel_id'], raw: true,
  });
  const out = {};
  for (const r of rows) {
    const id = Number(r.pay_channel_id);
    if (!Number.isInteger(id) || id <= 0) continue;
    out[id] = {
      keep: num(r.new_sign_count) > 0 ? round4(1 - num(r.new_refund_count) / num(r.new_sign_count)) : null,
      arpu_new: num(r.new_sign_count) > 0 ? round2(num(r.new_sign_amount) / num(r.new_sign_count)) : null,
      arpu_ren: num(r.renewal_count) > 0 ? round2(num(r.renewal_amount) / num(r.renewal_count)) : null,
      new_sign_count: Math.round(num(r.new_sign_count)),
    };
  }
  return out;
}

// 队列行对应的「扣费事件月」= cohort_month + period_no 个月（period_no=1 即签约后第 1 个月扣费）。
// 表的唯一键是 (cohort_month, channel, product, pay_channel, period_no)，没有事件日期列；
// 以 as_of 为观察截止日时，只能把「事件月已完整过去（月末 <= as_of）」的行视为已观测，
// 否则会把 as_of 之后才发生的续费结果（未来数据）喂进队列曲线（审计 R4 P1-8）。
function cohortEventMonth(row) {
  const m = String(row.cohort_month || '').slice(0, 7);
  const k = Number(row.period_no);
  if (!MONTH_RE.test(m) || !Number.isInteger(k) || k < 1 || k > MAX_PERIODS) return null;
  return addMonths(m, k);
}

function filterCohortRowsForAsOf(rows, asOf) {
  if (!asOf) return rows;
  const cutoff = String(asOf).slice(0, 10);
  return (rows || []).filter((row) => {
    const eventMonth = cohortEventMonth(row);
    return !!eventMonth && monthEnd(eventMonth) <= cutoff;
  });
}

async function loadCohortRows(filters, asOf) {
  if (!CpsRenewalCohort) return [];
  const where = {};
  const ch = parseIds(filters.channel_ids);
  const pr = parseIds(filters.product_ids);
  const pay = parseIds(filters.pay_channel_ids);
  if (ch.length) where.channel_id = { [Op.in]: ch };
  if (pr.length) where.product_id = { [Op.in]: pr };
  if (pay.length) where.pay_channel_id = { [Op.in]: pay };
  const rows = await CpsRenewalCohort.findAll({ where, raw: true });
  return filterCohortRowsForAsOf(rows, asOf);
}

/* =============================== 主入口 =============================== */

/**
 * @param {object} params
 *   channel_ids / product_ids / pay_channel_ids  维度过滤（逗号串或数组）
 *   as_of            'YYYY-MM-DD'，默认取该维度下最新有数据的日期
 *   horizon_months   未来月数，默认 6
 *   overrides        { keep, arpu_new, arpu_ren, retention, after_sale_rate, new_sign_monthly:{'2026-10':50000} }
 *   scenario         { pause_from, pause_months, pause_ratio, resume_ratio, resume_ramp_months }
 *   group_by         'channel' | 'pay_channel'（额外输出分组参数，主序列仍是合计）
 */
async function getCohortForecast(params = {}) {
  const filters = {
    channel_ids: params.channel_ids,
    product_ids: params.product_ids,
    pay_channel_ids: params.pay_channel_ids,
  };
  const horizon = Number.isFinite(Number(params.horizon_months))
    ? clamp(Math.round(Number(params.horizon_months)), 1, 24) : HORIZON_MONTHS;

  // 锚点日：显式传入必须是 YYYY-MM-DD（正则守卫，防 NaN/注入进 where）
  let requestedAsOf = null;
  if (params.as_of !== undefined && params.as_of !== null && params.as_of !== '') {
    if (!isDateStr(String(params.as_of).slice(0, 10))) {
      const err = new Error('as_of 需为 YYYY-MM-DD');
      err.badRequest = true;
      throw err;
    }
    requestedAsOf = String(params.as_of).slice(0, 10);
  }
  // 观测点 = 「数据到哪天」，不是「问的是哪天」（2026-09-03 复审 M2）：
  // as_of=2026-09-30 而日报只到 9/2 时，原来把 9 月当成已完结整月——2 天的新签当一个月，
  // legacy 池清零、10 月预测塌一半、断档 −97% critical。现在按 ≤as_of 的最新数据日锚定，并把裁剪留痕。
  const latest = await CpsDailyMetric.findOne({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
    where: buildWhere(filters, null, requestedAsOf),
    attributes: [[fn('MAX', col('stat_date')), 'd']],
    raw: true,
  });
  let asOf = null;
  if (latest?.d) asOf = latest.d instanceof Date ? latest.d.toISOString().slice(0, 10) : String(latest.d).slice(0, 10);
  const asOfClamped = !!(requestedAsOf && asOf && asOf < requestedAsOf);
  if (!asOf) {
    return {
      as_of: null, insufficient_data: true, reason: '所选维度下没有任何日报数据',
      model_version: CPS_COHORT_MODEL_VERSION, monthly: [], params: null,
    };
  }

  const allMonths = await loadMonthlyHistory(filters, asOf);
  if (allMonths.length < 2) {
    return {
      as_of: asOf, insufficient_data: true,
      reason: `月度历史不足（现有 ${allMonths.length} 个月，队列模型至少需要 2 个月）`,
      model_version: CPS_COHORT_MODEL_VERSION, monthly: [], params: null,
    };
  }

  const anchorMonth = monthOf(asOf);
  const anchorIsComplete = asOf >= monthEnd(anchorMonth);
  const anchorRow = allMonths.find((m) => m.month === anchorMonth) || null;
  const history = allMonths.filter((m) => (anchorIsComplete ? m.month <= anchorMonth : m.month < anchorMonth));
  if (!history.length) {
    return {
      as_of: asOf, insufficient_data: true, reason: '没有任何已完结月份，无法给出队列基线',
      model_version: CPS_COHORT_MODEL_VERSION, monthly: [], params: null,
    };
  }

  // 退款口径留存（对照 + 池递推不可用时的兜底）
  const windowStart = monthStart(history[Math.max(0, history.length - CALIB_MONTHS)].month);
  const refundRet = await cpsRetentionModel
    .estimateRetention({ channel_ids: parseIds(filters.channel_ids), product_ids: parseIds(filters.product_ids) }, windowStart, asOf)
    .catch(() => ({ monthly_retention: null }));

  const overrides = params.overrides || {};
  const calParams = calibrateParams(history, {
    anchor_month: anchorMonth,
    anchor_complete: anchorIsComplete,
    overrides,
    allow_defaults: params.allow_defaults !== false,
    refund_retention: refundRet.monthly_retention,
  });

  const newsignTail = await loadNewSignTail(filters, asOf);
  // 近 7 日均值只作展示对照：2026-08 的 14 日窗口里有 7 天是风控停摆的 0，
  // 用 14 日均补齐当月会明显偏保守。两个都摆出来，让人自己判断要不要人工覆盖。
  const newsignTail7 = await loadNewSignTail(filters, asOf, 7);
  const cohortRows = await loadCohortRows(filters, asOf).catch(() => []);
  const sizeOf = (m) => {
    const row = allMonths.find((x) => x.month === m);
    if (!row || !(row.new_sign_count > 0)) return 0;
    return row.new_sign_count * clamp(1 - row.new_refund_count / row.new_sign_count, 0, 1);
  };
  const curves = buildCohortCurves(cohortRows, sizeOf);

  const anchorPartial = anchorIsComplete || !anchorRow ? null : {
    elapsed_days: Number(asOf.slice(8, 10)),
    actual: anchorRow,
  };

  // 人工指定的月度新签（覆盖）
  const planRaw = overrides.new_sign_monthly || {};
  const plan = {};
  const planApplied = [];
  for (const [m, v] of Object.entries(planRaw)) {
    if (!isMonthStr(m)) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) continue;
    plan[m] = n;
    planApplied.push(m);
  }

  const baseInput = {
    history, anchor_month: anchorMonth, anchor_partial: anchorPartial,
    params: calParams, horizon_months: horizon, new_sign_plan: plan,
    curves, newsign_daily_tail: newsignTail,
  };
  let monthly = projectMonthly(baseInput);
  monthly = attachSensitivityBand(monthly, baseInput);

  // 情景（支付通道风控暂停 → 恢复）
  const scenario = normalizeScenario(params.scenario, anchorMonth);
  let scenarioMonthly = null;
  if (scenario) {
    const scPlan = { ...plan };
    for (const row of monthly) {
      if (row.is_actual) continue;
      if (scPlan[row.month] === undefined) scPlan[row.month] = row.new_sign_count;
      scPlan[row.month] = scPlan[row.month] * scenarioFactor(scenario, row.month);
    }
    scenarioMonthly = projectMonthly({ ...baseInput, new_sign_plan: scPlan });
  }

  const payCoverage = await loadPayChannelCoverage(filters, windowStart, asOf);
  const byPayChannel = payCoverage.tagged > 0
    ? await loadPayChannelParams(filters, windowStart, asOf) : {};

  // 分渠道参数（让人看得见「哪个渠道的 keep 更差」）
  const byChannel = {};
  const chIds = parseIds(filters.channel_ids);
  if (params.include_by_channel !== false) {
    const chRows = await CpsDailyMetric.findAll({ systemBypass: 'cps_model：CPS 模型内部只读聚合',
      where: buildWhere(filters, monthStart(history[Math.max(0, history.length - CALIB_MONTHS)].month), asOf),
      attributes: [
        'channel_id',
        ...['new_sign_count', 'new_refund_count', 'new_sign_amount', 'renewal_count', 'renewal_amount']
          .map((f) => [fn('COALESCE', fn('SUM', col(f)), 0), f]),
      ],
      group: ['channel_id'], raw: true,
    });
    for (const r of chRows) {
      const id = Number(r.channel_id);
      if (!Number.isInteger(id) || id <= 0) continue;
      byChannel[id] = {
        keep: num(r.new_sign_count) > 0 ? round4(1 - num(r.new_refund_count) / num(r.new_sign_count)) : null,
        arpu_new: num(r.new_sign_count) > 0 ? round2(num(r.new_sign_amount) / num(r.new_sign_count)) : null,
        arpu_ren: num(r.renewal_count) > 0 ? round2(num(r.renewal_amount) / num(r.renewal_count)) : null,
        new_sign_count: Math.round(num(r.new_sign_count)),
      };
    }
  }

  const gap = evaluateCohortGap({ monthly, params: calParams, anchor_month: anchorMonth });

  return {
    as_of: asOf,
    anchor_month: anchorMonth,
    anchor_complete: anchorIsComplete,
    insufficient_data: false,
    model_version: CPS_COHORT_MODEL_VERSION,
    interval_source: 'param_sensitivity',
    requested_as_of: requestedAsOf,     // 调用方问的日期；as_of 是真正锚定的数据日
    as_of_clamped: asOfClamped,
    gmv_basis: 'board_actual_amount',   // total_gmv 与看板 actual_amount 同式（毛额−售后退款，预测段首月按 N×ARPU 毛额）；total_gmv_net = 看板 − 新签退款 − 续费退款
    monthly,
    scenario: scenario ? { ...scenario, monthly: scenarioMonthly } : null,
    quarters: rollupQuarters(monthly, asOf),
    cohort_gap: gap,
    params: {
      keep: calParams.keep,
      arpu_new: calParams.arpu_new,
      arpu_ren: calParams.arpu_ren,
      retention: calParams.retention,
      after_sale_rate: calParams.after_sale_rate,
      renewal_refund_rate: calParams.renewal_refund_rate,
      defaults_applied: calParams.defaults_applied || [],   // 哪些参数回落了经验值（source=calibrated_with_defaults 时非空）
      lifetime_months: calParams.lifetime_months,
      source: calParams.source,
      overrides_applied: calParams.overrides_applied.concat(planApplied.length ? ['new_sign_monthly'] : []),
      new_sign_months_overridden: planApplied,
      retention_source: calParams.retention_source,
      retention_candidates: calParams.retention_candidates,
      se_keep: calParams.se_keep,
      se_retention: calParams.se_retention,
      window_months: calParams.window_months,
      arpu_window_months: calParams.arpu_window_months,
      measured: calParams.measured,
      by_channel: byChannel,
      by_pay_channel: byPayChannel,
      newsign_daily_tail14: round2(newsignTail),
      newsign_daily_tail7: round2(newsignTail7),
      pay_channel_coverage_pct: payCoverage.pct,
      pay_channel_tagged_rows: payCoverage.tagged,
      pay_channel_total_rows: payCoverage.rows,
      cohort_table_rows: cohortRows.length,
      cohort_months_with_curve: Object.keys(curves),
    },
  };
}

/** 月度序列 → 本季/下季/全年合计（与日模型的 horizons 对照用） */
function rollupQuarters(monthly, asOf) {
  if (!monthly.length) return [];
  const byMonth = new Map(monthly.map((m) => [m.month, m]));
  const anchor = monthly.find((m) => !m.is_actual) || monthly[monthly.length - 1];
  const [y, mm] = (asOf ? monthOf(asOf) : anchor.month).split('-').map(Number);
  const q = Math.floor((mm - 1) / 3);
  const defs = [
    { key: 'current_quarter', label: '本季度', year: y, months: [q * 3 + 1, q * 3 + 2, q * 3 + 3] },
    { key: 'next_quarter', label: '下季度', year: q === 3 ? y + 1 : y, months: q === 3 ? [1, 2, 3] : [(q + 1) * 3 + 1, (q + 1) * 3 + 2, (q + 1) * 3 + 3] },
    { key: 'full_year', label: '本年度', year: y, months: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
  ];
  return defs.map((d) => {
    let total = 0, p25 = 0, p75 = 0, covered = 0, actualMonths = 0, missing = 0;
    for (const m of d.months) {
      const key = `${d.year}-${String(m).padStart(2, '0')}`;
      const row = byMonth.get(key);
      if (!row) { missing += 1; continue; }
      total += num(row.total_gmv);
      p25 += num(row.p25 ?? row.total_gmv);
      p75 += num(row.p75 ?? row.total_gmv);
      covered += 1;
      if (row.is_actual) actualMonths += 1;
    }
    return {
      key: d.key, label: d.label,
      months_covered: covered, months_missing: missing, actual_months: actualMonths,
      total_gmv: round2(total), p25: round2(p25), p75: round2(p75),
      complete: missing === 0,
    };
  });
}

/**
 * 队列断档检测（供 cron 调用）：跑一次全维度队列模型并返回断档结论。
 * best-effort：任何异常向上抛，由调用方决定要不要外发失败告警。
 */
async function checkCohortGap(asOf, options = {}) {
  const data = await getCohortForecast({ as_of: asOf, horizon_months: 3, include_by_channel: false, ...options });
  if (data.insufficient_data) return null;
  return data.cohort_gap ? { ...data.cohort_gap, as_of: data.as_of, params: data.params } : null;
}

module.exports = {
  getCohortForecast,
  checkCohortGap,
  CPS_COHORT_MODEL_VERSION,
  _internal: {
    monthOf, addMonths, monthDiff, daysInMonth, monthEnd, parseIds, standardError,
    retentionFromPoolRecursion, calibrateParams, projectMonthly, attachSensitivityBand,
    survivalAt, buildCohortCurves, evaluateCohortGap, normalizeScenario, scenarioFactor,
    rollupQuarters, cohortEventMonth, filterCohortRowsForAsOf, DEFAULTS, MAX_PERIODS, TAIL_CUTOFF,
  },
};
