/**
 * 经营预测 AI 诊断（二期）：输入 预测全量(含达标路径/构成校验) + 开放告警,
 * 产出结构化 {conclusion, causes[], actions[]}。actions 可由前端一键 materialize 成行动项。
 * LLM 不可用/失败时回退规则诊断（与全站 AI 降级哲学一致）；结果缓存 5 分钟。
 */
const { Op } = require('sequelize');
const { clientErrorMessage } = require('../../utils/clientError');
const { ForecastAlertEvent } = require('../../models');
const { success, error } = require('../../utils/response');
const dashboardForecastService = require('../../services/dashboardForecastService');
const aiLLMProvider = require('../services/aiLLMProvider');
const aiCache = require('../../services/aiCacheService');

const TTL_SECONDS = 300;

function num(v) { return Number(v) || 0; }
function fmtWan(v) {
  const n = num(v);
  return Math.abs(n) >= 10000 ? `${(n / 10000).toFixed(1)}亿` : `${Math.round(n)}万`;
}

// 剥掉喂 LLM 无用且占 token 的字段
function leanIndicators(indicators) {
  return (indicators || []).map((i) => ({
    name: i.name,
    unit: i.unit,
    direction: i.basis?.direction,
    attainment_pct: i.basis?.attainment_pct,
    time_progress_pct: i.basis?.time_progress_pct,
    applied_model: i.basis?.applied_model || 'qoq',
    method: i.basis?.method,                 // v10：target / pace / prior / actual
    quarter_state: i.basis?.quarter_state,   // locked / pending_entry / insufficient / normal
    year_state: i.basis?.year_state,         // locked = 累计实际已过全年目标，概率不再有意义
    prob_quarter: i.achievement?.current_quarter?.prob_pct,
    season_source: i.basis?.season_source,
    composition_check: i.basis?.composition_check || undefined,
    p50_quarter: i.horizons?.find((h) => h.key === 'current_quarter')?.p50,
    p50_year: i.horizons?.find((h) => h.key === 'full_year')?.p50,
    year_confidence: i.horizons?.find((h) => h.key === 'full_year')?.confidence,
    prob_year: i.achievement?.full_year?.prob_pct,
    gap_year: i.achievement?.full_year?.gap,
    path_to_target: i.path_to_target ? {
      gap: i.path_to_target.gap,
      required_qoq_pct: i.path_to_target.required_qoq_pct,
      applied_qoq_pct: i.path_to_target.applied_qoq_pct,
      required_daily_uplift: i.path_to_target.required_daily_uplift,
      line_contributions: i.path_to_target.line_contributions,
    } : undefined,
  }));
}

// 规则兜底诊断：不依赖 LLM 也要能给出可执行的东西
function ruleFallback(fc, alerts) {
  // 已锁定（累计已过目标）的指标不进「最差三项」：它们的 100% 不是风险排序该比的东西
  const withTarget = (fc.indicators || []).filter((i) => i.achievement?.full_year && i.achievement.full_year.state !== 'locked');
  const sorted = [...withTarget].sort((a, b) => num(a.achievement.full_year.prob_pct) - num(b.achievement.full_year.prob_pct));
  const worst = sorted.slice(0, 3);

  const conclusionParts = worst.map((i) => {
    const fy = i.achievement.full_year;
    return `${i.name} 全年达成概率 ${Math.round(num(fy.prob_pct))}%${num(fy.gap) > 0 ? `(预计${i.basis?.direction === 'lower_better' ? '超标' : '缺口'} ${fmtWan(fy.gap)}${i.unit === '万元' ? '' : i.unit || ''})` : ''}`;
  });
  const causes = [];
  for (const i of worst) {
    if (num(i.basis?.attainment_pct) < num(i.basis?.time_progress_pct)) {
      causes.push(`${i.name} 本季达成 ${i.basis.attainment_pct}% 慢于时间进度 ${i.basis.time_progress_pct}%`);
    }
  }
  const gmv = (fc.indicators || []).find((x) => x.name === 'GMV');
  if (gmv?.basis?.composition_check?.diverged) causes.push(gmv.basis.composition_note);
  for (const a of (alerts || []).slice(0, 3)) causes.push(a.title);

  const actions = [];
  for (const i of worst) {
    const p = i.path_to_target;
    if (p && num(p.gap) > 0) {
      if (p.required_qoq_pct != null) {
        actions.push({
          title: `${i.name} 追赶方案:剩余季度环比需提到 ${p.required_qoq_pct}%`,
          description: `当前外推环比 ${p.applied_qoq_pct}%,全年缺口 ${fmtWan(p.gap)}。剩余季度需达到 ${p.needed_quarters?.map((q) => `${q.quarter} ${fmtWan(q.value)}`).join('、') || '—'}`,
          priority: 'high',
        });
      }
      if (p.required_daily_uplift > 0) {
        actions.push({
          title: `${i.name} 需日均增量约 ¥${Math.round(p.required_daily_uplift)}`,
          description: `按剩余 ${p.days_left || '?'} 天摊分全年缺口 ${fmtWan(p.gap)} 的参考值`,
          priority: 'high',
        });
      }
      if (Array.isArray(p.line_contributions) && p.line_contributions.length) {
        actions.push({
          title: 'GMV 缺口按业务线分摊追赶',
          description: p.line_contributions.map((l) => `${l.name} 补 ${fmtWan(l.needed_extra)}(占 ${l.share_pct}%)`).join('、'),
          priority: 'medium',
        });
      }
    }
  }
  if (!actions.length) actions.push({ title: '保持当前节奏并跟踪周变化', description: '各指标预测未见显著缺口,关注预测页"较上周"变化与告警', priority: 'low' });

  return {
    conclusion: conclusionParts.length ? conclusionParts.join('；') + '。' : '各指标暂无全年目标或数据不足,无法给出诊断结论。',
    causes: causes.slice(0, 5),
    actions: actions.slice(0, 5),
    generated_by: 'rule',
  };
}

function normalizeResult(out, fallback) {
  if (!out || typeof out !== 'object') return fallback;
  const conclusion = typeof out.conclusion === 'string' && out.conclusion.trim().length >= 10 ? out.conclusion.trim() : null;
  const causes = Array.isArray(out.causes) ? out.causes.filter((c) => typeof c === 'string' && c.trim()).slice(0, 6) : [];
  const actions = Array.isArray(out.actions)
    ? out.actions
      .filter((a) => a && typeof a.title === 'string' && a.title.trim())
      .slice(0, 6)
      .map((a) => ({
        title: String(a.title).slice(0, 120),
        description: String(a.description || '').slice(0, 500),
        priority: ['low', 'medium', 'high', 'urgent'].includes(a.priority) ? a.priority : 'medium',
      }))
    : [];
  if (!conclusion || !actions.length) return fallback;
  return { conclusion, causes, actions, generated_by: 'ai' };
}

/** POST /ai/forecast-diagnosis  body: {factors?} */
async function forecastDiagnosis(req, res) {
  try {
    const factors = req.body?.factors;
    const deptFilter = req.deptFilter || null;
    const fc = await dashboardForecastService.getForecast({ factors, deptFilter });

    const alertWhere = { status: 'open' };
    if (deptFilter) { alertWhere.scope_type = 'dept'; alertWhere.scope_id = deptFilter; }
    const alerts = await ForecastAlertEvent.findAll({
      where: alertWhere, order: [['created_at', 'DESC']], limit: 10, raw: true,
    }).catch(() => []);

    const cacheKey = aiCache.createCacheKey('forecast_diagnosis', {
      as_of: fc.as_of, deptFilter, factors: fc.factors,
      alerts: alerts.map((a) => a.id),
    });
    const cached = await aiCache.getCached(cacheKey);
    if (cached) return success(res, { ...cached, cached: true });

    const fallback = ruleFallback(fc, alerts);
    if (!aiLLMProvider.isAvailable()) return success(res, fallback);

    try {
      const context = {
        as_of: fc.as_of,
        current_quarter: fc.current_quarter,
        quarter_time_progress_pct: fc.quarter_time_progress_pct,
        indicators: leanIndicators(fc.indicators),
        open_alerts: alerts.map((a) => ({ title: a.title, level: a.level, suggestion: a.suggestion })),
        cps: fc.cps_linkage ? { renewal_daily: fc.cps_linkage.renewal_daily, newsign_daily: fc.cps_linkage.newsign_daily } : null,
      };
      const result = await aiLLMProvider.chat({
        json: true,
        taskType: 'forecast_diagnosis',
        user: req.user,
        systemPrompt: '你是业绩增长系统的经营诊断助手。基于经营预测数据(含达成概率、缺口、达标路径反解、开放告警),输出 JSON:{"conclusion":"120字内的总体结论","causes":["归因,每条40字内,最多5条"],"actions":[{"title":"行动标题","description":"怎么做,100字内","priority":"high|medium|low"}]}。行动要具体可执行、面向管理层,数字引用输入数据,不要编造。direction=lower_better 的指标越低越好,gap>0 表示预计超标。',
        prompt: JSON.stringify(context),
        fallback: null,
        // 用户拍板（2026-10）：预测诊断开思考 low；provider 在开思考时把超时下限抬到 90s
        reasoningEffort: 'low',
        maxTokens: 3000,
        timeout: 25000,
        temperature: 0.3,
      });
      const final = normalizeResult(result, fallback);
      if (final.generated_by === 'ai') aiCache.setCached(cacheKey, 'forecast_diagnosis', final, TTL_SECONDS).catch(() => {});
      return success(res, final);
    } catch (llmErr) {
      console.error('forecastDiagnosis LLM 降级:', llmErr.message);
      return success(res, { ...fallback, degraded: true });
    }
  } catch (err) {
    console.error('forecastDiagnosis error:', err);
    return error(res, clientErrorMessage(err, 'AI 预测诊断失败'));
  }
}

module.exports = { forecastDiagnosis, _internal: { ruleFallback, normalizeResult, leanIndicators } };
