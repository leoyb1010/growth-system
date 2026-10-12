const { todayString, addDays } = require('../utils/businessDate');

const PROJECT_STATUSES = ['未启动', '进行中', '合作中', '阻塞中', '风险', '完成'];
const PRIORITY_MAP = [
  { words: ['紧急', '马上', '立刻', 'urgent'], value: 'urgent' },
  { words: ['高优先级', '重要', 'high'], value: 'high' },
  { words: ['低优先级', '不急', 'low'], value: 'low' },
];

function compact(str) {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

function extractProgress(text) {
  const m = text.match(/(?:进度|完成度|推进到|到|达到)?\s*(\d{1,3})\s*%?/);
  if (!m) return undefined;
  const value = Number(m[1]);
  if (!Number.isFinite(value) || value < 0 || value > 100) return undefined;
  if (!text.includes('%') && !/(进度|完成度|推进到|达到)/.test(text)) return undefined;
  return value;
}

function extractStatus(text) {
  for (const s of PROJECT_STATUSES) {
    if (text.includes(s)) return s;
  }
  if (/延期|风险|卡住|阻塞|问题/.test(text)) return text.includes('阻塞') || text.includes('卡住') ? '阻塞中' : '风险';
  if (/完成|搞定|结束/.test(text)) return '完成';
  if (/开始|启动/.test(text)) return '进行中';
  return undefined;
}

function extractDueDate(text) {
  // 日期一律走 utils/businessDate 的业务时区（Asia/Shanghai），不能用 toISOString().slice(0,10) ——
  // 那取的是 UTC 日期，北京时间 0:00-8:00 之间会整体差一天，「今天/明天」创建的行动项
  // 截止日直接错位（2026-09-02 审计 L-2）。全站其他取日处（cpsAlertService / cpsController 等）
  // 用的也是这套工具，保持同一口径。
  const today = todayString();
  if (/今天/.test(text)) return today;
  if (/明天/.test(text)) return addDays(today, 1);
  const m = text.match(/(\d{1,2})[月/-](\d{1,2})[日号]?/);
  if (m) {
    const y = today.slice(0, 4);
    const mm = String(m[1]).padStart(2, '0');
    const dd = String(m[2]).padStart(2, '0');
    return `${y}-${mm}-${dd}`;
  }
  return null;
}

function extractProjectHint(text) {
  const patterns = [
    /(?:更新|记录|同步|推进|补充)(?:一下)?(.+?)(?:项目|进展|今天|昨日|昨天|进度|风险|，|,|。|$)/,
    /(.+?)(?:项目|那个|这块|这条).*(?:进度|更新|推进|完成|风险)/,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m && compact(m[1]).length >= 2) return compact(m[1]).replace(/[「」“”]/g, '');
  }
  const quoted = text.match(/[「“](.+?)[」”]/);
  if (quoted) return compact(quoted[1]);
  return compact(text).slice(0, 80);
}

function parseAction(text) {
  const title = compact(text.replace(/^(帮我|请|创建|新增|加一个|记录一个)?(行动项|待办|todo|任务)[:：]?/i, ''));
  let priority = 'medium';
  for (const item of PRIORITY_MAP) {
    if (item.words.some(w => text.includes(w))) priority = item.value;
  }
  return {
    intent: 'action_item.create',
    payload: {
      title: title.slice(0, 200),
      description: title.slice(0, 1000),
      priority,
      due_date: extractDueDate(text),
    }
  };
}

function parseRisk(text) {
  const title = compact(text.replace(/^(帮我|请|记录|新增|加一个)?(风险|风险项)[:：]?/i, ''));
  const riskLevel = /严重|重大|critical/.test(text) ? 'critical' : /高风险|high/.test(text) ? 'high' : 'medium';
  return {
    intent: 'risk_register.create',
    payload: {
      title: title.slice(0, 200) || 'Agent 记录的风险',
      description: title.slice(0, 2000),
      risk_level: riskLevel,
      probability: /可能|大概率|容易/.test(text) ? 'high' : 'medium',
    },
    targetHint: extractProjectHint(text)
  };
}

function parseProjectUpdate(text) {
  const progress = extractProgress(text);
  const status = extractStatus(text);
  const noRisk = /无风险|没有风险|暂无风险|风险暂时没有/.test(text);
  const riskMatch = text.match(/(?:风险|问题|卡点|阻塞)[:：是为]?(.+?)(?:。|，|,|$)/);
  const nextMatch = text.match(/(?:下步|下一步|下周|明天|后续|接下来)[:：]?(.+?)(?:。|$)/);
  const cleaned = compact(text)
    .replace(/进度\s*(到|达到)?\s*\d{1,3}\s*%?/g, '')
    .replace(/无风险|没有风险|暂无风险|风险暂时没有/g, '');

  return {
    intent: 'project.quick_update',
    targetHint: extractProjectHint(text),
    payload: {
      weekly_progress: cleaned.slice(0, 1000),
      progress_pct: progress,
      status,
      risk_desc: noRisk ? '' : (riskMatch ? compact(riskMatch[1]).slice(0, 1000) : undefined),
      next_action: nextMatch ? compact(nextMatch[1]).slice(0, 1000) : undefined,
    }
  };
}

// ===== 2026-10 新增三个只读意图：诊断项目 / 找商机 / 本周风险 =====
const STRIP_DIAG = /(帮我|请|给|做|一下|一次|看看|项目|的)?(诊断|体检)(一下|下)?/g;
const STRIP_OPP = /(帮我|请|给|找找|找一下|搜一下|搜搜|看看|挖一挖|有没有|有什么)?(找)?(商机|延展机会|合作机会|机会)(吗|呢)?/g;

function cleanHint(text, re) {
  const h = compact(String(text).replace(re, ' ').replace(/[?？!！。，,]/g, ' '));
  return h.length >= 2 ? h.slice(0, 80) : '';
}

function parseDiagnose(text) {
  return { intent: 'project.diagnose', targetHint: cleanHint(text, STRIP_DIAG) || extractProjectHint(text), payload: {}, matchedBy: 'regex' };
}

function parseOpportunity(text) {
  return { intent: 'opportunity.search', targetHint: cleanHint(text, STRIP_OPP) || extractProjectHint(text), payload: {}, matchedBy: 'regex' };
}

const WEEKLY_RISK_RE = /(本周|这周|这礼拜|最近)(有什么|有哪些|的)?(风险|卡点)|风险(项目)?(有哪些|清单|汇总)|(哪些|什么)项目(有风险|卡住|停滞)/;
const DIAGNOSE_RE = /(诊断|体检)/;
const OPPORTUNITY_RE = /(商机|延展机会|合作机会)|((找|搜|挖).{0,4}机会)/;
// 明显是在报进展：命中这些词就按项目更新走，不再问模型
const PROJECT_UPDATE_HINT_RE = /(进度|进展|完成|推进|更新|同步|上线|签约|对接|交付|已经|今天|昨天|\d{1,3}\s*%)/;

function parseIntent(rawText) {
  const text = compact(rawText);
  if (!text) return { intent: 'unknown', payload: {} };
  if (WEEKLY_RISK_RE.test(text)) return { intent: 'risk.weekly', payload: { query: text }, matchedBy: 'regex' };
  if (DIAGNOSE_RE.test(text)) return parseDiagnose(text);
  if (OPPORTUNITY_RE.test(text)) return parseOpportunity(text);
  if (/^(查|查询|看看|列出|有哪些|什么)/.test(text)) {
    return { intent: 'query', payload: { query: text }, matchedBy: 'regex' };
  }
  if (/(行动项|待办|todo|任务)/i.test(text) && /(创建|新增|加|记录|帮我)/.test(text)) {
    return { ...parseAction(text), matchedBy: 'regex' };
  }
  if (/(风险|延期|阻塞|卡住|问题)/.test(text) && /(记录|新增|加|风险台账|可能|存在)/.test(text)) {
    return { ...parseRisk(text), matchedBy: 'regex' };
  }
  // 兜底：当成项目更新。带明显进展词的算 regex 命中；其余标 default，交给 resolveIntent 问模型
  return { ...parseProjectUpdate(text), matchedBy: PROJECT_UPDATE_HINT_RE.test(text) ? 'regex' : 'default' };
}

const INTENT_PROMPT = `你是工作助手的意图分类器。把用户的一句话分到下列之一：
project_update（汇报某个项目的进展/状态/进度）、action_create（新建待办/行动项）、risk_create（登记一条风险）、
query（查询数据，不改东西）、project_diagnose（诊断/体检某个项目）、opportunity_search（为某个项目找商机/合作机会）、
weekly_risk（问本周有哪些风险/卡点）、unknown（都不是）。
project_hint：句中提到的项目名称片段（没有就填 null）。只输出 JSON：{"intent":"…","project_hint":null}`;

/**
 * 正则兜不住时（parseIntent 落到 default）用模型分类（不开思考），再映射回各解析器。
 * 模型不可用/失败/不合格 → 保持 parseIntent 的原结果（项目更新），行为与之前一致。
 */
async function resolveIntent(rawText, { user = null, llm = null } = {}) {
  const parsed = parseIntent(rawText);
  if (parsed.matchedBy !== 'default') return parsed;
  const text = compact(rawText);
  let provider = llm;
  try { provider = provider || require('../ai/services/aiLLMProvider'); } catch (e) { return parsed; }
  if (!provider.isAvailable()) return parsed;
  let out = null;
  try {
    out = await provider.chatJSON({
      systemPrompt: INTENT_PROMPT,
      prompt: text.slice(0, 500),
      taskType: 'agent_intent',
      userId: user?.id || null,
      fallback: null,
      normalize: require('../ai/utils/aiSchemas').normalizeIntent,
      reasoningEffort: 'none',
      maxTokens: 200,
      timeout: 15000,
      temperature: 0,
    });
  } catch (e) {
    return parsed;
  }
  if (!out) return parsed;
  const hint = out.project_hint || undefined;
  const withLlm = (r) => ({ ...r, matchedBy: 'llm', ...(hint && r.targetHint !== undefined ? { targetHint: hint } : {}) });
  switch (out.intent) {
    case 'project_update': return withLlm(parseProjectUpdate(text));
    case 'action_create': return withLlm(parseAction(text));
    case 'risk_create': return withLlm(parseRisk(text));
    case 'query': return { intent: 'query', payload: { query: text }, matchedBy: 'llm' };
    case 'project_diagnose': return withLlm(parseDiagnose(text));
    case 'opportunity_search': return withLlm(parseOpportunity(text));
    case 'weekly_risk': return { intent: 'risk.weekly', payload: { query: text }, matchedBy: 'llm' };
    default: return { intent: 'query', payload: { query: text }, matchedBy: 'llm' };
  }
}

module.exports = { parseIntent, resolveIntent, extractProgress, extractStatus, extractProjectHint };
