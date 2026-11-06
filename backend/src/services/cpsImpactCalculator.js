/**
 * CPS 影响金额计算器（活系统一期，2026-11-06）
 * ------------------------------------------------------------------
 * 纯函数，不读库、不调 LLM。作战室里的每一个「影响金额」都从这里出，AI 只能引用、不能估。
 *
 * 递推（与队列模型同一结构，见 cpsCohortForecastService.projectMonthly）：
 *   C_m      = N_m × keep                       当月排退后存活新签
 *   GMV_m    ≈ C_m × ARPU_new + R_m × ARPU_ren  GMV 代理值
 *   R_{m+1}  = (R_m + C_m) × r                  续费池递推
 *
 * 情景值 = 模型基线 total_gmv × (情景代理 GMV / 基线代理 GMV)。
 * 为什么用「比」而不是直接用代理值：生产模型的 total_gmv 还扣了售后、走了传承池与真实曲线，
 * 代理值只用来量「这个情景相对基线多/少几成」，绝对水平仍锚在生产模型上——
 * 情景与基线因此同口径，基线情景的比恒为 1，不会凭空造出一个台阶。
 *
 * 诚实规则：参数缺一个就返回 null 并说明缺什么，绝不用默认值顶替测量值。
 */

const round2 = (v) => Math.round(Number(v) * 100) / 100;
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const num = (v) => (isNum(v) ? Number(v) : 0);
const MONTH_RE = /^\d{4}-\d{2}$/;

function daysInMonth(month) {
  const [y, m] = String(month).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 递推需要的四个参数，缺哪个就报哪个 */
const REQUIRED_PARAMS = ['keep', 'retention', 'arpu_new', 'arpu_ren'];
function missingParams(params) {
  if (!params || typeof params !== 'object') return [...REQUIRED_PARAMS];
  return REQUIRED_PARAMS.filter((k) => !isNum(params[k]));
}

/**
 * 从队列模型输出抽出计算器基线：锚点月（可能是半月）起的预测月。
 * @param {object} cohort getCohortForecast 的返回
 * @returns {{ rows: Array, params: object|null, missing: string[], source: object }}
 */
function baselineFromCohort(cohort) {
  if (!cohort || cohort.insufficient_data || !Array.isArray(cohort.monthly)) {
    return { rows: [], params: null, missing: [...REQUIRED_PARAMS], source: { model: null, reason: cohort?.reason || '队列模型无输出' } };
  }
  const p = cohort.params || {};
  const params = { keep: p.keep, retention: p.retention, arpu_new: p.arpu_new, arpu_ren: p.arpu_ren };
  const rows = cohort.monthly
    .filter((m) => !m.is_actual && MONTH_RE.test(m.month))
    .map((m) => ({
      month: m.month,
      days: daysInMonth(m.month),
      is_partial: !!m.is_partial,
      base_total: num(m.total_gmv),
      base_p25: isNum(m.p25) ? Number(m.p25) : null,
      base_p75: isNum(m.p75) ? Number(m.p75) : null,
      base_new_sign: num(m.new_sign_count),
      base_renewal: num(m.renewal_count),
    }));
  return {
    rows,
    params,
    missing: missingParams(params),
    source: {
      model: cohort.model_version || null,
      as_of: cohort.as_of || null,
      params_source: p.source || null,
      defaults_applied: p.defaults_applied || [],
      retention_source: p.retention_source || null,
    },
  };
}

/** 代理 GMV 递推：rows 提供起点续费池，plan[i] 是第 i 个月的新签单数 */
function simulate(rows, params, plan) {
  const { keep, retention: r, arpu_new: an, arpu_ren: ar } = params;
  let R = num(rows[0] && rows[0].base_renewal);
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const N = Math.max(0, num(plan[i]));
    const C = N * keep;
    out.push({ gmv: C * an + R * ar, renewal_units: R, new_sign: N, surviving: C });
    R = (R + C) * r;
  }
  return out;
}

/**
 * 情景 → 每月新签计划。
 *   total_daily     { daily, from_month? }                          全局日均新签改成 X（Demo 的「放量维持 2,500/日」与滑杆）
 *   global_factor   { factor, from_month? }                         全局新签 × 系数（通道风控重演 ×0.07）
 *   channel_daily   { current_daily, target_daily, from_month? }   某渠道日均新签从 current 调到 target
 *   channel_restore { current_daily, normal_daily, from_month? }   某渠道恢复到常态（常态取哨兵的长基线）
 * from_month 缺省 = 第一个完整预测月（锚点月是半月，已发生的部分改不了）。
 */
function planFor(rows, scenario) {
  const base = rows.map((r) => r.base_new_sign);
  if (!scenario || !scenario.type || scenario.type === 'baseline') return { plan: base, from_month: null };
  const firstFull = (rows.find((r) => !r.is_partial) || rows[0] || {}).month || null;
  const from = MONTH_RE.test(String(scenario.from_month || '')) ? scenario.from_month : firstFull;
  const applies = (r) => from && r.month >= from;
  let fn;
  switch (scenario.type) {
    case 'total_daily': {
      if (!isNum(scenario.daily) || Number(scenario.daily) < 0) throw badScenario('daily 需为非负数');
      fn = (r) => Number(scenario.daily) * r.days;
      break;
    }
    case 'global_factor': {
      if (!isNum(scenario.factor) || Number(scenario.factor) < 0 || Number(scenario.factor) > 10) throw badScenario('factor 需在 0–10 之间');
      fn = (r) => r.base_new_sign * Number(scenario.factor);
      break;
    }
    case 'channel_daily':
    case 'channel_restore': {
      const target = scenario.type === 'channel_restore' ? scenario.normal_daily : scenario.target_daily;
      if (!isNum(scenario.current_daily) || !isNum(target)) throw badScenario('渠道情景需要 current_daily 与目标日均');
      const delta = Number(target) - Number(scenario.current_daily);
      fn = (r) => Math.max(0, r.base_new_sign + delta * r.days);
      break;
    }
    default:
      throw badScenario(`未知情景类型 ${scenario.type}`);
  }
  return { plan: rows.map((r, i) => (applies(r) ? fn(r) : base[i])), from_month: from };
}

function badScenario(msg) {
  const e = new Error(msg);
  e.badRequest = true;
  return e;
}

/**
 * 跑一个情景。
 * @returns {{ ok, missing?, reason?, from_month, months:[{month, base, scenario, delta, new_sign, renewal_units}], target, basis }}
 *   target：目标月（默认最后一个预测月）的 { month, base, scenario, delta }
 */
function runScenario(baseline, scenario, { target_month: targetMonth } = {}) {
  const rows = (baseline && baseline.rows) || [];
  const missing = baseline ? baseline.missing || missingParams(baseline.params) : [...REQUIRED_PARAMS];
  if (!rows.length) return { ok: false, missing, reason: '没有预测月，算不了情景' };
  if (missing.length) return { ok: false, missing, reason: `缺参数：${missing.join('、')}（取不到就不算，不用默认值顶替）` };

  const { plan: basePlan } = planFor(rows, null);
  const { plan, from_month: fromMonth } = planFor(rows, scenario);
  const b = simulate(rows, baseline.params, basePlan);
  const s = simulate(rows, baseline.params, plan);

  const months = rows.map((r, i) => {
    const ratio = b[i].gmv > 0 ? s[i].gmv / b[i].gmv : null;
    const val = ratio == null ? null : r.base_total * ratio;
    return {
      month: r.month,
      base: round2(r.base_total),
      scenario: val == null ? null : round2(val),
      delta: val == null ? null : round2(val - r.base_total),
      new_sign: Math.round(s[i].new_sign),
      renewal_units: Math.round(s[i].renewal_units),
    };
  });
  const t = (targetMonth && months.find((m) => m.month === targetMonth)) || months[months.length - 1];
  return {
    ok: true,
    from_month: fromMonth,
    months,
    target: t ? { month: t.month, base: t.base, scenario: t.scenario, delta: t.delta } : null,
    basis: describeBasis(baseline, scenario),
  };
}

function describeBasis(baseline, scenario) {
  const p = baseline.params;
  const model = baseline.source && baseline.source.model ? ` ${baseline.source.model}` : '';
  const head = `队列模型${model}基线 × 情景/基线递推比（keep ${p.keep}、月留存 ${p.retention}、ARPU ${p.arpu_new}/${p.arpu_ren}）`;
  const s = scenario || {};
  const what = {
    total_daily: `日均新签 ${s.daily} 单`,
    global_factor: `全局新签 ×${s.factor}`,
    channel_daily: `渠道日均新签 ${s.current_daily} → ${s.target_daily} 单`,
    channel_restore: `渠道恢复常态 ${s.current_daily} → ${s.normal_daily} 单/日`,
  }[s.type];
  return what ? `${head}；情景：${what}` : head;
}

/**
 * 单位经济（每个新签的生命周期价值）。
 *   LTV 毛 = keep × (ARPU_new + ARPU_ren × r / (1 − r))
 *   LTV 净 = LTV 毛 × (1 − after_sale_rate)
 *   我方 / 渠道分成：our_share_rate（cps_pay_channels）；为空取 0.30 并标「默认值」
 */
const DEFAULT_OUR_SHARE = 0.30;
function unitEconomics(params = {}, { our_share_rate: shareRate = null } = {}) {
  const missing = missingParams(params);
  if (missing.length) return { ok: false, missing, reason: `缺参数：${missing.join('、')}` };
  const { keep, retention: r, arpu_new: an, arpu_ren: ar } = params;
  if (!(Number(r) < 1)) return { ok: false, missing: ['retention'], reason: '月留存 ≥ 1，生命周期发散' };
  const renewalPeriods = Number(r) / (1 - Number(r));
  const gross = Number(keep) * (Number(an) + Number(ar) * renewalPeriods);
  const asr = isNum(params.after_sale_rate) ? Number(params.after_sale_rate) : null;
  const net = asr == null ? null : gross * (1 - asr);
  const shareMeasured = isNum(shareRate) && Number(shareRate) >= 0 && Number(shareRate) <= 1;
  const share = shareMeasured ? Number(shareRate) : DEFAULT_OUR_SHARE;
  const base = net == null ? gross : net;
  return {
    ok: true,
    ltv_gross: round2(gross),
    ltv_net: net == null ? null : round2(net),
    renewal_periods: round2(renewalPeriods),
    after_sale_rate: asr,
    after_sale_source: asr == null ? 'missing' : 'measured',
    our_share_rate: share,
    share_source: shareMeasured ? 'cps_pay_channels' : 'default',
    share_note: shareMeasured ? null : `默认值 ${DEFAULT_OUR_SHARE}（支付通道未配置留成比例）`,
    // 分成基于净值；净值算不出（售后率缺）时基于毛值，并在 share_basis 里写明
    share_basis: net == null ? 'gross' : 'net',
    our_value: round2(base * share),
    channel_value: round2(base * (1 - share)),
    formula: 'keep×(ARPU_new + ARPU_ren×r/(1−r))；净值 ×(1−售后率)',
  };
}

module.exports = {
  baselineFromCohort,
  runScenario,
  unitEconomics,
  missingParams,
  DEFAULT_OUR_SHARE,
  _internal: { simulate, planFor, daysInMonth, REQUIRED_PARAMS },
};
