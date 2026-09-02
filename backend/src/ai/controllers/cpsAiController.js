const dayjs = require('dayjs');
const { clientErrorMessage } = require('../../utils/clientError');
const { success, error } = require('../../utils/response');
const cpsAiContextBuilder = require('../services/cpsAiContextBuilder');
const cpsPromptBuilder = require('../services/cpsAiPromptBuilder');
const cpsForecastService = require('../../services/cpsForecastService');
const aiLLMProvider = require('../services/aiLLMProvider');
const aiCache = require('../../services/aiCacheService');
const { canSeeCpsSensitive, maskMetricSensitive } = require('../../utils/cpsAccess');

// CPS AI 结果缓存 TTL（秒）：同一日期/筛选维度的分析在窗口内秒回，避免重复 10s+ 的 LLM 调用
const CPS_AI_TTL = 300;

function parseIdList(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : String(value).split(',');
  return list.map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

// ==================== 出口脱敏（与 cpsController 同口径） ====================
// cpsController.maskCpsResponse 定义在控制器内部且未导出，从 ai 层反向 require 控制器会绕出
// 一圈依赖，这里按同样两步就地实现：先剔金额（只读观察者），再剔成本类敏感字段。
// 两处口径必须一起改（后续应把 maskCpsResponse 整体下沉进 utils/cpsAccess，届时删掉这段）。
const AMOUNT_KEY_RE = /(_amount$|^amount$|unit_price|price$|revenue|income|gmv)/i;
function stripAmounts(data) {
  if (Array.isArray(data)) return data.map(stripAmounts);
  if (data && typeof data === 'object' && !(data instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(data)) {
      if (AMOUNT_KEY_RE.test(k)) continue;
      out[k] = stripAmounts(v);
    }
    return out;
  }
  return data;
}
function isCountOnly(req) {
  return !!(req.dataScope?.countOnly || req.access?.cpsCountOnly);
}
function maskCpsAiResponse(req, data) {
  return maskMetricSensitive(isCountOnly(req) ? stripAmounts(data) : data, canSeeCpsSensitive(req));
}

/**
 * 解析生效的 CPS 筛选条件，并强制套用**三层收窄**（渠道 → 产品白名单 → 金额脱敏），
 * 与 utils/cpsAccess + cpsController 的口径保持一致。
 *
 * 2026-09-02 审计 M-9：这里此前只套了渠道层，产品白名单（req.dataScope.productIds，
 * 由 middleware/auth 从 users.cps_product_ids 解析）完全没用上，product_ids 直接取客户端 body ——
 * 于是「只授权看某系列产品」的渠道账号，能让 AI 分析并复述本渠道全部产品的数据。
 */
function resolveCpsScope(req) {
  const body = req.body || {};
  const filters = {
    channel_ids: body.channel_ids || null,
    product_ids: body.product_ids || null,
  };
  // 第 1 层：渠道。渠道账号忽略前端传入的 channel_ids，只能分析自己绑定的渠道。
  if (req.dataScope?.type === 'cps_channel' && req.dataScope.value) {
    filters.channel_ids = String(req.dataScope.value);
  }

  // 第 2 层：产品白名单。客户端传入的 product_ids 与白名单取交集；越界即拒（不是静默裁剪）——
  // 静默裁剪会让越权请求看起来"成功"，白名单外的产品 id 也就成了可探测的存在性信号。
  const allowedProductIds = parseIdList(req.dataScope?.productIds);
  if (allowedProductIds.length) {
    const requested = parseIdList(body.product_ids);
    const outside = requested.filter((id) => !allowedProductIds.includes(id));
    if (outside.length) {
      const err = new Error('无权分析未授权产品的数据');
      err.scopeError = true;
      throw err;
    }
    filters.product_ids = (requested.length ? requested : allowedProductIds).join(',');
  }

  // scopeTag 纳入缓存 key，确保不同数据范围的用户绝不命中彼此的缓存。
  // 产品白名单也必须进 tag：同一渠道下白名单不同的两个账号，结果集是不一样的。
  const base = req.dataScope?.type === 'cps_channel' ? `ch:${req.dataScope.value}` : (req.dataScope?.type || 'all');
  const scopeTag = allowedProductIds.length ? `${base}|p:${allowedProductIds.join('.')}` : base;
  return { filters, scopeTag, allowedProductIds };
}

/**
 * 情景模拟里的 target_product_ids 同样是客户端可控的产品维度，必须过同一道白名单。
 * 不校验的话，白名单账号可以借"只对这些产品加系数"反推出白名单外产品的量级。
 */
function assertScenarioProductsInScope(body, allowedProductIds) {
  if (!allowedProductIds.length) return;
  const targets = parseIdList(body.target_product_ids);
  const outside = targets.filter((id) => !allowedProductIds.includes(id));
  if (outside.length) {
    const err = new Error('无权对未授权产品做情景模拟');
    err.scopeError = true;
    throw err;
  }
}

function fallbackPeriodAnalysis(ctx) {
  const s = ctx.executive_signals || {};
  const findings = ctx.rule_findings || [];
  const top = s.top_channel;
  return {
    headline: findings.some(f => ['critical', 'high'].includes(f.level)) ? 'CPS存在需处理风险' : 'CPS整体无硬性异常',
    risk_level: findings.some(f => f.level === 'critical') ? 'critical' : findings.some(f => f.level === 'high') ? 'high' : findings.some(f => f.level === 'medium') ? 'medium' : 'low',
    performance: `周期实收${s.period_actual_amount || 0}，签约${s.period_actual_count || 0}单，退款${s.refund_count || 0}笔，退款率${s.refund_rate_pct || 0}%，客诉${s.complaint_count || 0}件。${top ? `贡献最高渠道为${top.name}，实收${top.amount}。` : ''}`,
    diagnosis: findings.map(f => ({ topic: f.type, finding: f.text, evidence: f.text, impact: f.level === 'low' ? '保持观察' : '需要业务复盘' })),
    channel_ranking: top ? [{ channel: top.name, conclusion: '当前贡献最高', reason: `实收${top.amount}，退款率${top.refund_rate_pct || 0}%`, action: '确认增长质量和可持续性' }] : [],
    product_ranking: (ctx.product_breakdown || []).slice(0, 3).map(p => ({ product: p.product_name, conclusion: '产品贡献/风险观察', reason: `实收${p.amount}，退款率${p.refund_rate_pct}%，客诉率${p.complaint_rate_pct}%`, action: p.refund_rate_pct >= 8 || p.complaint_rate_pct >= 1 ? '优先复盘链路告知和用户质量' : '保持观察' })),
    risk_focus: findings.filter(f => f.level !== 'low').map(f => ({ scope: f.type, risk: f.text, evidence: f.text, suggestion: '会后指定负责人复盘并给出处理动作' })),
    next_period_actions: [{ owner: '运营', action: '复盘TOP渠道和高退款/高客诉产品，输出下周期调整建议', priority: 'P1', check_metric: '实收、退款率、客诉率' }],
    meeting_questions: findings.map(f => f.text),
    isMock: true,
  };
}

async function dailyInsight(req, res) {
  try {
    const statDate = req.body?.stat_date || dayjs().subtract(1, 'day').format('YYYY-MM-DD');
    const { filters, scopeTag } = resolveCpsScope(req);
    const cacheKey = aiCache.createCacheKey('cps_daily_insight', { statDate, ...filters, scopeTag });
    const cached = await aiCache.getCached(cacheKey);
    if (cached) return success(res, maskCpsAiResponse(req, { ...cached, cached: true }));

    const ctx = await cpsAiContextBuilder.buildDailyContext(statDate, { ...req.body, ...filters });
    const fallback = fallbackPeriodAnalysis(ctx);
    if (!aiLLMProvider.isAvailable()) return success(res, maskCpsAiResponse(req, fallback));
    try {
      const prompt = cpsPromptBuilder.buildDailyInsightPrompt(ctx);
      const result = await aiLLMProvider.chat({ prompt, user: req.user, taskType: 'cps_daily_insight', responseFormat: false, fallback, maxTokens: 4000 });
      if (result && !result.isMock) aiCache.setCached(cacheKey, 'cps_daily_insight', result, CPS_AI_TTL).catch(() => {});
      return success(res, maskCpsAiResponse(req, result || fallback));
    } catch (llmErr) {
      // LLM 临时不可用：降级为规则分析，绝不把错误抛给前端
      console.error('CPS dailyInsight LLM 降级:', llmErr.message);
      return success(res, maskCpsAiResponse(req, { ...fallback, degraded: true }));
    }
  } catch (err) {
    // scopeError 是本文件显式抛出的越权拒绝（中文用户文案），必须回 403 而不是默认 400
    if (err.scopeError) return error(res, err.message, 403, 403);
    console.error('CPS dailyInsight error:', err);
    return error(res, clientErrorMessage(err, 'AI 日洞察失败'));
  }
}

async function periodAnalysis(req, res) {
  try {
    const body = req.body || {};
    const { filters, scopeTag } = resolveCpsScope(req);
    const cacheKey = aiCache.createCacheKey('cps_period_analysis', {
      start_date: body.start_date || null,
      end_date: body.end_date || null,
      granularity: body.granularity || null,
      ...filters,
      scopeTag,
    });
    const cached = await aiCache.getCached(cacheKey);
    if (cached) return success(res, maskCpsAiResponse(req, { ...cached, cached: true }));

    const ctx = await cpsAiContextBuilder.buildPeriodContext({ ...body, ...filters });
    const fallback = fallbackPeriodAnalysis(ctx);
    if (!aiLLMProvider.isAvailable()) return success(res, maskCpsAiResponse(req, fallback));
    try {
      const prompt = cpsPromptBuilder.buildPeriodAnalysisPrompt(ctx);
      const result = await aiLLMProvider.chat({ prompt, user: req.user, taskType: 'cps_period_analysis', responseFormat: false, fallback, maxTokens: 4000 });
      if (result && !result.isMock) aiCache.setCached(cacheKey, 'cps_period_analysis', result, CPS_AI_TTL).catch(() => {});
      return success(res, maskCpsAiResponse(req, result || fallback));
    } catch (llmErr) {
      console.error('CPS periodAnalysis LLM 降级:', llmErr.message);
      return success(res, maskCpsAiResponse(req, { ...fallback, degraded: true }));
    }
  } catch (err) {
    if (err.scopeError) return error(res, err.message, 403, 403);
    console.error('CPS periodAnalysis error:', err);
    return error(res, clientErrorMessage(err, 'AI 周期分析失败'));
  }
}

function fmtYi(v) {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(2)}亿`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(1)}万`;
  return String(Math.round(n));
}

// 规则降级：LLM 不可用时，直接用预测数字拼一份可读解读，绝不报错给前端
function fallbackForecastInsight(forecast) {
  if (forecast.insufficient_data) {
    return { headline: '连续日数据不足，暂无法给出可信预测', confidence_note: forecast.message || '需要更多连续日数据', drivers: [], horizon_reads: [], scenario_read: '', risks: [], actions: [], isMock: true };
  }
  const m = forecast.model || {};
  const scenarioActive = forecast.scenario && Number(forecast.scenario.new_sign_factor) !== 1;
  const horizonReads = (forecast.horizons || []).map((h) => ({
    horizon: h.label,
    read: `${h.label}中性预测约 ${fmtYi(h.baseline.p50)}（${fmtYi(h.baseline.p25)}~${fmtYi(h.baseline.p75)}），其中已落袋 ${fmtYi(h.actual_to_date)}。`,
    number: `P50 ${fmtYi(h.baseline.p50)} / 区间 ${fmtYi(h.baseline.p25)}~${fmtYi(h.baseline.p75)}`,
    confidence: h.confidence,
  }));
  let scenarioRead = '当前为基准情景（维持现状）。';
  if (scenarioActive) {
    const worst = [...(forecast.horizons || [])].sort((a, b) => (a.delta?.pct ?? 0) - (b.delta?.pct ?? 0))[0];
    scenarioRead = worst ? `按当前新签假设，冲击最大的是${worst.label}：相对基准${worst.delta.amount >= 0 ? '增加' : '减少'} ${fmtYi(Math.abs(worst.delta.amount))}（${worst.delta.pct}%）。` : '';
  }
  return {
    headline: `续费地板日均 ${fmtYi(m.renewal_daily)}、新签日均 ${fmtYi(m.newsign_daily)}（续费占比${m.renewal_share_pct}%），波动主要来自新签`,
    confidence_note: '本季度/本半年度大部分已发生，置信较高；下季度与本年度含较多外推，仅供情景参考',
    drivers: [
      { factor: '续费地板', reading: '相对稳定，是收入底盘', evidence: `续费日均 ${fmtYi(m.renewal_daily)}` },
      { factor: '新签动能', reading: m.trend_slope_per_day >= 0 ? '近期走平偏升' : '近期走弱', evidence: `日斜率 ${m.trend_slope_per_day}，R²${m.trend_r2}` },
      { factor: '波动', reading: '日波动较大，区间需关注', evidence: `日波动 ${fmtYi(m.daily_volatility)}` },
    ],
    horizon_reads: horizonReads,
    scenario_read: scenarioRead,
    risks: [],
    actions: [{ owner: '投放', action: '关注新签流是否可持续，结合预算计划用情景模拟评估缺口', priority: 'P1', watch_metric: '新签净额日均、退款率' }],
    isMock: true,
  };
}

async function forecastInsight(req, res) {
  try {
    const body = req.body || {};
    const { filters, scopeTag, allowedProductIds } = resolveCpsScope(req);
    assertScenarioProductsInScope(body, allowedProductIds);
    const scenario = {
      new_sign_factor: body.new_sign_factor,
      effective_from: body.effective_from,
      recover_after_days: body.recover_after_days,
      renewal_decay_monthly: body.renewal_decay_monthly,
      target_product_ids: body.target_product_ids,
    };
    const forecast = await cpsForecastService.getForecast({ ...filters, as_of: body.as_of, scenario });

    const cacheKey = aiCache.createCacheKey('cps_forecast_insight', {
      as_of: forecast.as_of, ...filters, ...scenario, scopeTag,
    });
    const cached = await aiCache.getCached(cacheKey);
    // forecast 里全是金额（p50/p25/p75、日均、缺口），此前整块裸奔直出，
    // 只读观察者与非敏感可见者拿到的是未脱敏数字（审计 M-9 的第二半）。三条返回路径都得过脱敏。
    if (cached) return success(res, maskCpsAiResponse(req, { ...cached, forecast, cached: true }));

    const fallback = fallbackForecastInsight(forecast);
    if (forecast.insufficient_data || !aiLLMProvider.isAvailable()) {
      return success(res, maskCpsAiResponse(req, { ...fallback, forecast }));
    }
    try {
      // 周序列对叙事无用且占 token，剥掉再喂 LLM（防 prompt 过长/输出截断）
      const { series_weekly, ...leanForecast } = forecast;
      const prompt = cpsPromptBuilder.buildForecastInsightPrompt(leanForecast);
      const result = await aiLLMProvider.chat({ prompt, user: req.user, taskType: 'cps_forecast_insight', responseFormat: false, fallback, maxTokens: 4000 });
      if (result && !result.isMock) aiCache.setCached(cacheKey, 'cps_forecast_insight', result, CPS_AI_TTL).catch(() => {});
      return success(res, maskCpsAiResponse(req, { ...(result || fallback), forecast }));
    } catch (llmErr) {
      console.error('CPS forecastInsight LLM 降级:', llmErr.message);
      return success(res, maskCpsAiResponse(req, { ...fallback, forecast, degraded: true }));
    }
  } catch (err) {
    if (err.scopeError) return error(res, err.message, 403, 403);
    console.error('CPS forecastInsight error:', err);
    return error(res, clientErrorMessage(err, 'AI 预测解读失败'));
  }
}

module.exports = {
  dailyInsight,
  periodAnalysis,
  forecastInsight,
  __private: { resolveCpsScope, assertScenarioProductsInScope, maskCpsAiResponse, parseIdList },
};
