/**
 * 结构化 AI 任务的 zod schema（2026-10 §5.4 a）
 * ------------------------------------------------------------------
 * 定位：chatJSON 第一次解析后先 safeParse；不通过就把精简后的 issues 回喂模型**再请求一次**（只一次），
 * 仍不通过才走调用方现有的规则兜底。ai_call_logs.structured_status 记 schema_ok / invalid / repaired / fell_back。
 *
 * 边界与 aiSchemas.js 的 normalize* 对齐：这里只校验「缺了它 normalize 就会判废」的那部分结构，
 * **不比 normalize 更严**——否则会把原本可用的结果推进兜底。字段白名单、枚举收敛、截断仍由 normalize 负责。
 * 字符串字段一律 nullish（模型常给 null），多余字段放行（looseObject）。
 */
const { z } = require('zod');
const { INTENTS } = require('./aiSchemas');

const optStr = z.string().nullish();
const nonEmpty = (min = 1) => z.string().trim().min(min);

const SCHEMAS = {
  // 个人提醒润色：normalizeDigestPolish 只要求 items 是数组
  personal_digest: z.looseObject({
    items: z.array(z.looseObject({ title: optStr, description: optStr, suggested_action: optStr, type: optStr, source_type: optStr })),
  }),
  // 预测告警建议：normalizeAlertSuggestion 要求 suggestion ≥ 20 字
  forecast_alert_suggestion: z.looseObject({ suggestion: nonEmpty(20) }),
  // 周度经营洞察：normalizeWeeklyInsight 要求 headline、≥1 条归因、≥1 条行动
  weekly_business_insight: z.looseObject({
    headline: nonEmpty(),
    attribution_chain: z.array(z.looseObject({ finding: nonEmpty(), subject: optStr, evidence: optStr })).min(1),
    actions: z.array(z.looseObject({ title: nonEmpty(2), why: optStr })).min(1),
    last_week_followup: optStr,
  }),
  // 商机雷达：normalizeOpportunityRadar 要求 opportunities 是数组
  opportunity_radar: z.looseObject({
    opportunities: z.array(z.looseObject({ title: optStr, quote: optStr, action: optStr })),
    note: optStr,
  }),
  // 延展机会（内部项目）
  project_opportunity: z.looseObject({
    opportunities: z.array(z.looseObject({ title: optStr, rationale: optStr, action: optStr })),
    insufficient: z.boolean().nullish(),
    note: optStr,
  }),
  // 旧版项目诊断：normalizeProjectDiagnosis 要求 headline
  project_diagnosis: z.looseObject({ headline: nonEmpty(), diagnosis_summary: optStr }),
  // 预测诊断：forecastAiController.normalizeResult 要求 conclusion ≥ 10 字且 ≥1 条带标题的行动
  forecast_diagnosis: z.looseObject({
    conclusion: nonEmpty(10),
    causes: z.array(z.unknown()).nullish(),
    actions: z.array(z.looseObject({ title: nonEmpty(), description: optStr })).min(1),
  }),
  // 项目体检 2.0：normalizeHealthCheck 要求 root_cause ≥ 6 字
  project_health_check: z.looseObject({ root_cause: nonEmpty(6) }),
  // Agent 意图兜底：intent 必须在枚举里
  agent_intent: z.looseObject({ intent: z.enum(INTENTS), project_hint: optStr }),
  // AI 备会分析：normalizeOperatingBrief 要求 summary
  weekly_operating_brief: z.looseObject({ summary: nonEmpty() }),
  // CPS 活系统 · 每日分析员（cpsInsightService）：结构不对就修一次，再不对走规则版简报。
  // 条目级的枚举、数字落地与编号核对在 cpsInsightService.validateItems 里逐条做（不合格的条目丢弃，不连坐整份）。
  cps_daily_analyst: z.looseObject({
    brief: z.looseObject({ headline: nonEmpty(), summary: optStr, today_focus: optStr, blind_spots: optStr }),
    items: z.array(z.looseObject({
      type: optStr, priority: optStr, title: optStr, evidence: optStr, suggested_action: optStr,
      candidate_ref: optStr, impact_ref: optStr,
    })),
  }),
  // CPS 活系统 · 人工投喂抽取（cpsIntelFeedService）
  cps_intel_extract: z.looseObject({
    intel_type: optStr, title: optStr, time_quote: optStr, magnitude_quote: optStr,
    confidence: optStr, confidence_reason: optStr, impact_level: optStr,
  }),
};

function schemaFor(taskType) {
  return SCHEMAS[taskType] || null;
}

/** 精简 issues：最多 5 条「路径: 说明」，用于回喂模型与写日志 */
function formatIssues(issues = []) {
  return issues.slice(0, 5).map((i) => {
    const p = Array.isArray(i.path) && i.path.length ? i.path.join('.') : '(根)';
    return `${p}: ${String(i.message || i.code || '不合格').slice(0, 80)}`;
  });
}

module.exports = { SCHEMAS, schemaFor, formatIssues };
