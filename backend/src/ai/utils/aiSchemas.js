/**
 * 结构化 LLM 输出的任务级规范化（2026-10 主动能力 P0-5）
 * ------------------------------------------------------------------
 * parseStructuredJSON 只保证「是个对象」。真正能安全落库/渲染的结果，必须按任务：
 *   · 白名单字段（多出来的一律丢弃，不透传给前端）；
 *   · 枚举值校验（不在枚举里 → 取默认或丢弃该条）；
 *   · 日期校验（只收真实存在的 YYYY-MM-DD）；
 *   · 引用校验（owner_user_id 必须在候选集合里，否则置空——不许模型编人）；
 *   · 关键字段缺失 → 返回 null，调用方回落规则版。
 * 范式同 forecastAiController.normalizeResult。
 */

const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strList = (v, maxItems = 5, maxLen = 120) => (Array.isArray(v)
  ? v.map((x) => str(typeof x === 'string' ? x : (x && (x.text || x.title)) || '', maxLen)).filter(Boolean).slice(0, maxItems)
  : []);
const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);

/** 只收真实存在的 YYYY-MM-DD（2026-02-30 这种拒收），其余返回 null */
function normalizeDate(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  const y = Number(s.slice(0, 4));
  if (y < 2000 || y > 2100) return null;
  return s;
}

const CONFIDENCE_ZH = ['高', '中', '低'];
function normalizeConfidenceZh(v) {
  if (CONFIDENCE_ZH.includes(v)) return v;
  const map = { high: '高', medium: '中', low: '低' };
  return map[String(v || '').toLowerCase()] || '低';
}

/**
 * 项目体检 2.0
 * @param {object} out LLM 原始对象
 * @param {{candidateOwners: Array<{id:number,name:string}>}} ctx
 */
function normalizeHealthCheck(out, ctx = {}) {
  if (!out || typeof out !== 'object') return null;
  const rootCause = str(out.root_cause, 400);
  if (rootCause.length < 6) return null;
  const owners = new Map((ctx.candidateOwners || []).map((u) => [Number(u.id), u.name]));
  const ft = out.followthrough && typeof out.followthrough === 'object' ? out.followthrough : {};
  const fulfilled = ft.fulfilled === true || ft.fulfilled === false ? ft.fulfilled : null;
  const ext = out.extension && typeof out.extension === 'object' ? out.extension : {};
  const gap = out.gap_contribution && typeof out.gap_contribution === 'object' ? out.gap_contribution : {};
  const amount = Number(gap.amount_wan);
  const suggestions = (Array.isArray(out.suggestions) ? out.suggestions : [])
    .filter((s) => s && typeof s === 'object' && str(s.title, 120).length >= 2)
    .slice(0, 5)
    .map((s) => {
      const oid = Number(s.owner_user_id);
      const valid = Number.isInteger(oid) && owners.has(oid);
      return {
        title: str(s.title, 120),
        owner_user_id: valid ? oid : null,
        owner_name: valid ? owners.get(oid) : null,
        due_date: normalizeDate(s.due_date),
      };
    });
  return {
    confidence: normalizeConfidenceZh(out.confidence),
    root_cause: rootCause,
    followthrough: {
      // 上周的「下一步」以输入为准，不采信模型复述
      last_next_action: ctx.lastNextAction != null ? ctx.lastNextAction : (str(ft.last_next_action, 300) || null),
      fulfilled,
      note: str(ft.note, 300),
    },
    extension: {
      next_steps: strList(ext.next_steps),
      knock_on: strList(ext.knock_on),
      dependencies: strList(ext.dependencies),
      risks: strList(ext.risks),
    },
    gap_contribution: {
      // 0 当「估不出」处理：实测模型在「目标没有金额、无法估算」时仍会填 0，界面上 0 万会被读成「没贡献」
      amount_wan: Number.isFinite(amount) && amount !== 0 && Math.abs(amount) < 1e7 ? Math.round(amount * 10) / 10 : null,
      note: str(gap.note, 300),
    },
    suggestions,
  };
}

/** 个人提醒润色：只接受 items 数组（摘要句不再向模型索取，由规则按真实条数生成） */
function normalizeDigestPolish(out) {
  if (!out || typeof out !== 'object' || !Array.isArray(out.items)) return null;
  return {
    items: out.items.filter((i) => i && typeof i === 'object').slice(0, 12).map((i) => ({
      type: str(i.type, 50),
      source_type: str(i.source_type, 50),
      source_id: i.source_id,
      title: str(i.title, 200),
      description: str(i.description, 1000),
      suggested_action: str(i.suggested_action, 500),
    })),
  };
}

const OPP_TYPES = ['partner_crossover', 'channel_reuse', 'fill_gap', 'pattern_copy'];
const CONF_EN = ['high', 'medium', 'low'];
/** 延展机会（内部项目文本） */
function normalizeOpportunityInternal(out) {
  if (!out || typeof out !== 'object' || !Array.isArray(out.opportunities)) return null;
  return {
    opportunities: out.opportunities
      .filter((o) => o && typeof o === 'object' && str(o.title, 200) && str(o.rationale, 600).length >= 8)
      .slice(0, 5)
      .map((o) => ({
        type: oneOf(o.type, OPP_TYPES, 'pattern_copy'),
        title: str(o.title, 200),
        rationale: str(o.rationale, 600),
        action: str(o.action, 300),
        confidence: oneOf(o.confidence, CONF_EN, 'medium'),
        related_projects: strList(o.related_projects, 6, 200),
      })),
    insufficient: out.insufficient === true,
    note: str(out.note, 300),
  };
}

const RADAR_TYPES = ['partner', 'channel', 'budget', 'policy', 'rival'];
/** 商机雷达联网提炼：ref/quote 的真实性校验仍在 collectWeb 里做（硬门），这里只收形状 */
function normalizeOpportunityRadar(out) {
  if (!out || typeof out !== 'object' || !Array.isArray(out.opportunities)) return null;
  return {
    opportunities: out.opportunities
      .filter((o) => o && typeof o === 'object')
      .slice(0, 8)
      .map((o) => ({
        ref: Number(o.ref),
        type: oneOf(o.type, RADAR_TYPES, 'partner'),
        title: str(o.title, 255),
        quote: str(o.quote, 1000),
        action: str(o.action, 500),
        confidence: oneOf(o.confidence, CONF_EN, 'medium'),
      })),
    note: str(out.note, 300),
  };
}

/** 预测告警建议润色 */
function normalizeAlertSuggestion(out) {
  if (!out || typeof out !== 'object') return null;
  const s = str(out.suggestion, 400);
  return s.length >= 20 ? { suggestion: s } : null;
}

const INTENTS = ['project_update', 'action_create', 'risk_create', 'query', 'project_diagnose', 'opportunity_search', 'weekly_risk', 'unknown'];
/** Agent 意图兜底分类 */
function normalizeIntent(out) {
  if (!out || typeof out !== 'object') return null;
  const intent = oneOf(out.intent, INTENTS, null);
  if (!intent) return null;
  return { intent, project_hint: str(out.project_hint, 80) || null };
}

const PRIORITY = ['low', 'medium', 'high', 'urgent'];
/** 周度经营洞察 */
function normalizeWeeklyInsight(out, ctx = {}) {
  if (!out || typeof out !== 'object') return null;
  const headline = str(out.headline, 120);
  const chain = (Array.isArray(out.attribution_chain) ? out.attribution_chain : [])
    .filter((c) => c && typeof c === 'object' && str(c.finding, 200))
    .slice(0, 6)
    .map((c) => ({
      level: oneOf(c.level, ['company', 'department', 'channel', 'project'], 'company'),
      subject: str(c.subject, 60),
      finding: str(c.finding, 200),
      evidence: str(c.evidence, 200),
    }));
  const owners = new Map((ctx.candidateOwners || []).map((u) => [Number(u.id), u.name]));
  const actions = (Array.isArray(out.actions) ? out.actions : [])
    .filter((a) => a && typeof a === 'object' && str(a.title, 120).length >= 2)
    .slice(0, 3)
    .map((a) => {
      const oid = Number(a.owner_user_id);
      const valid = Number.isInteger(oid) && owners.has(oid);
      return {
        title: str(a.title, 120),
        why: str(a.why, 200),
        owner_user_id: valid ? oid : null,
        owner_name: valid ? owners.get(oid) : null,
        priority: oneOf(a.priority, PRIORITY, 'medium'),
        due_date: normalizeDate(a.due_date),
      };
    });
  if (!headline || !chain.length || !actions.length) return null;
  return { headline, attribution_chain: chain, actions, last_week_followup: str(out.last_week_followup, 300) };
}

const pickObjList = (v, fields, maxItems = 6, maxLen = 200) => (Array.isArray(v)
  ? v.filter((x) => x && typeof x === 'object').slice(0, maxItems).map((x) => {
    const o = {};
    for (const f of fields) o[f] = str(x[f], maxLen);
    return o;
  }).filter((o) => fields.some((f) => o[f]))
  : []);

/** AI 备会分析 */
function normalizeOperatingBrief(out) {
  if (!out || typeof out !== 'object') return null;
  const summary = str(out.summary, 300);
  if (!summary) return null;
  return {
    summary,
    key_changes: strList(out.key_changes, 6, 200),
    high_risk_projects: pickObjList(out.high_risk_projects, ['project', 'reason', 'question', 'next_action']),
    kpi_deviations: pickObjList(out.kpi_deviations, ['indicator', 'reason_guess', 'action']),
    decision_topics: strList(out.decision_topics, 6, 200),
    follow_up_people: pickObjList(out.follow_up_people, ['name', 'topic', 'expected_output']),
    copy_material: str(out.copy_material, 1500),
  };
}

/**
 * 旧版项目诊断（AI 面板）。提示词里没有给候选人 ID，模型给的 owner_id 一律不可信 → 置空；
 * 日期非法置空；枚举越界取默认。
 */
function normalizeProjectDiagnosis(out) {
  if (!out || typeof out !== 'object') return null;
  const headline = str(out.headline, 60);
  if (!headline) return null;
  return {
    headline,
    diagnosis_summary: str(out.diagnosis_summary, 300),
    root_causes: strList(out.root_causes, 5, 160),
    recommended_actions: (Array.isArray(out.recommended_actions) ? out.recommended_actions : [])
      .filter((a) => a && typeof a === 'object' && str(a.title, 120)).slice(0, 5)
      .map((a) => ({ title: str(a.title, 120), description: str(a.description, 300), priority: oneOf(a.priority, PRIORITY, 'medium'), owner_id: null, due_date: normalizeDate(a.due_date) })),
    risk_candidates: (Array.isArray(out.risk_candidates) ? out.risk_candidates : [])
      .filter((r) => r && typeof r === 'object' && str(r.title, 120)).slice(0, 5)
      .map((r) => ({ title: str(r.title, 120), description: str(r.description, 300), risk_level: oneOf(r.risk_level, ['low', 'medium', 'high', 'critical'], 'medium'), mitigation_plan: str(r.mitigation_plan, 300), owner_id: null })),
    weekly_report_material: str(out.weekly_report_material, 400),
    meeting_questions: strList(out.meeting_questions, 5, 160),
  };
}

module.exports = {
  normalizeOperatingBrief,
  normalizeProjectDiagnosis,
  normalizeDate,
  normalizeConfidenceZh,
  normalizeHealthCheck,
  normalizeDigestPolish,
  normalizeOpportunityInternal,
  normalizeOpportunityRadar,
  normalizeAlertSuggestion,
  normalizeIntent,
  normalizeWeeklyInsight,
  INTENTS,
};
