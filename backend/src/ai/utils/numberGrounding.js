/**
 * 数字落地校验（2026-10 §5.4 b）：模型写出的每个数字都必须能在输入上下文里找到。
 * ------------------------------------------------------------------
 * 这是防 AI 编数最便宜的办法：日报、周洞察里出现一个输入里没有的数字，大概率是模型自己算的或编的。
 *
 * 判定（groundNumber）：输出里的数字 n（带显示精度 d 位小数、单位 u）在输入数字集合里有 c 满足
 *   |c − n·f| ≤ 0.5·10^−d·f，f 取单位换算倍数之一：
 *     无单位 → 1；万 → 1e4 或 1（输入本来就以万计）；亿 → 1e8、1e4 或 1；% / pp → 1 或 0.01（输入是比值）。
 *   比较取绝对值（「下降 12%」对得上输入的 −12）。
 * 不检查（不算事实数字）：日期（2026-10-17、10/17、10 月 17 日、2026 年）、季度/周次（Q4、W42、第 3 周）、
 *   0–10 的小整数（序号、条数，编造的代价低、误伤的代价高）、2000–2100 的年份整数。
 *
 * 处理（groundText）：按句切分，含未核实数字的句子删掉；整段都删光了就保留原文并标「（未核实）」——
 * 不能让必填字段变空（调用方的 normalize 会把整份结果判废）。删掉/标注的句数记日志。
 */

const SKIP_KEYS = new Set(['type', 'source_type', 'source_id', 'priority', 'level', 'due_date', 'confidence', 'owner_name', 'owner_user_id', 'risk_level', 'intent', 'ref']);
const UNVERIFIED = '（未核实）';
// 句子里带这些明确的外部引用说法，才允许用外部来源的数字核验（泛词「搜索」「来源」不算）
const EXTERNAL_MARK = /外部(?:检索|公开|来源|数据|报道|信息|网页)|联网(?:检索|搜索)|公开(?:报道|资料|数据|信息)|据(?:外部|公开|联网)/;
// 同一句里出现内部经营断言时，即使带了外部标记也不放行——外部数字不能顶替内部数据。
// 只留第一人称与系统专有口径；「预测」「指标」这类词外部报道里也常见，不算内部断言
// 「商机台账」是外部来源的载体，不算内部断言；其它「台账」仍算
const INTERNAL_CLAIM = /我司|本公司|我方|本部门|我们(?:公司|部门|团队)|实收|完成率|达成率|达成概率|缺口|(?<!商机)台账|看板|系统(?:里|内)/;

/** 输入上下文里的全部数字 */
function contextNumbers(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?/g)) {
    const v = Number(m[0]);
    if (Number.isFinite(v)) out.push(Math.abs(v));
  }
  return out;
}

// 先抹掉不算事实数字的片段（保留占位，避免把前后数字拼在一起）
const NON_FACT_PATTERNS = [
  // 链接里的 id / 参数不是事实数字：只吃 URL 合法字符，遇到中文、全角标点、空白就停
  /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g,
  /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/g,
  /\d{4}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号])?)?/g,
  /\d{1,2}\s*月\s*\d{1,2}\s*[日号]?/g,
  /\d{1,2}\/\d{1,2}(?!\d)/g,
  /[QqWw]\s*\d{1,2}(?!\d)/g,
  /第\s*\d+\s*(?:周|季度?|期|名|位|条|项|步|天)/g,
  /\d{1,2}:\d{2}/g,
];

/** 输出文本里需要核实的数字：[{ raw, value, decimals, unit }] */
function factNumbers(text) {
  let s = String(text || '');
  for (const re of NON_FACT_PATTERNS) s = s.replace(re, ' ');
  const out = [];
  for (const m of s.matchAll(/(-?\d+(?:,\d{3})*(?:\.\d+)?)\s*(亿|万|%|％|pp|个百分点)?/g)) {
    const numStr = m[1].replace(/,/g, '');
    const value = Math.abs(Number(numStr));
    if (!Number.isFinite(value)) continue;
    const decimals = numStr.includes('.') ? numStr.split('.')[1].length : 0;
    const unit = m[2] ? (m[2] === '％' ? '%' : m[2] === '个百分点' ? 'pp' : m[2]) : '';
    if (!unit && decimals === 0 && value <= 10) continue;
    if (!unit && decimals === 0 && value >= 2000 && value <= 2100) continue;
    out.push({ raw: m[0].trim(), value, decimals, unit });
  }
  return out;
}

function factorsOf(unit) {
  if (unit === '亿') return [1e8, 1e4, 1];
  if (unit === '万') return [1e4, 1];
  if (unit === '%' || unit === 'pp') return [1, 0.01];
  return [1];
}

// 由输入两两推算出来的数也算有出处（2026-10-17 审计）：完成率 850/1000→85%、增幅 (a−b)/b、缺口 a−b、合计 a+b。
// 只对两个输入数字做一步运算——模型再怎么「推算」，也必须是输入里两个真实数字的直接结果。
const PAIR_LIMIT = 400; // 去重后最多取 400 个输入数字参与两两推算（16 万对，单条数字 < 10ms）

function derivedCandidates(fact, ctx) {
  const uniq = [...new Set(ctx)].filter((v) => v > 0).slice(0, PAIR_LIMIT);
  const out = [];
  if (fact.unit === '%' || fact.unit === 'pp') {
    for (const a of uniq) for (const b of uniq) {
      if (a === b) continue;
      out.push(a / b * 100, Math.abs(a - b) / b * 100);
      if (fact.unit === 'pp') out.push(Math.abs(a - b));
    }
  } else {
    for (let i = 0; i < uniq.length; i++) for (let j = i + 1; j < uniq.length; j++) out.push(Math.abs(uniq[i] - uniq[j]), uniq[i] + uniq[j]);
  }
  return out;
}

function matchAny(fact, values) {
  for (const f of (fact.unit === '%' || fact.unit === 'pp') ? [1] : factorsOf(fact.unit)) {
    const target = fact.value * f;
    const tol = 0.5 * Math.pow(10, -fact.decimals) * f + 1e-9 * Math.max(1, target);
    for (const c of values) if (Math.abs(c - target) <= tol) return true;
  }
  return false;
}

function groundNumber(fact, ctx) {
  for (const f of factorsOf(fact.unit)) {
    const target = fact.value * f;
    const tol = 0.5 * Math.pow(10, -fact.decimals) * f + 1e-9 * Math.max(1, target);
    for (const c of ctx) if (Math.abs(c - target) <= tol) return true;
  }
  return matchAny(fact, derivedCandidates(fact, ctx));
}

// 英文问号只在后面是空白或结尾时才算句末：链接里的 ?id=1 不能把句子劈开
const SENTENCE_END = /(?<=[。；;！!？\n])|(?<=[?])(?=\s|$)/;
function splitSentences(text) {
  return String(text).split(SENTENCE_END).filter((x) => x !== '');
}
// 流式门控用同一个规则：匹配到就切
const SENTENCE_BREAK = /[。；;！!？\n]|\?(?=\s|$)/;

/**
 * @param {string} text
 * @param {number[]} ctx 内部数据里的数字（系统可信来源）
 * @param {number[]|null} extCtx 外部来源（联网检索）里的数字：只对**标明来自外部**的句子放行，
 *        内部事实仍必须落在 ctx 里——防止外部网页里的数字被当成系统数据复述。
 * @returns {{ text: string, removed: number, flagged: number, unverified: string[] }}
 */
// 列表项：- / * / · 开头，或「1.」「1)」「1、」开头（后两者要求后面有空白或直接是文字，
// 「500.5 万元」这种以小数开头的普通句子不能被当成列表项）
const LIST_ITEM = /^\s*(?:[-*·]\s|\d+[.)]\s|\d+、\s*)/;
const LEAD_IN = /[:：][*_]*\s*\n?\s*$/; // 「外部检索显示：」「**外部检索显示：**」这样的引导句

// 核验和重读历史只按最终可见的分句推进状态，内部断言优先于外部列表。
function classifySentence(s, state) {
  if (!s.trim()) {
    if (s.includes('\n')) state.listLine = false;
    return false;
  }
  const list = LIST_ITEM.test(s) || state.listLine;
  const internal = INTERNAL_CLAIM.test(s);
  const explicit = EXTERNAL_MARK.test(s);
  const inherited = !!state.extCarry && !!list;
  state.extCarry = !internal && ((explicit && LEAD_IN.test(s)) || inherited);
  state.listLine = !!list && !s.endsWith('\n');
  return !internal && (explicit || inherited);
}

function groundText(text, ctx, extCtx = null, state = {}) {
  const sentences = splitSentences(text);
  const kept = [];
  const unverified = [];
  let removed = 0;
  for (const raw of sentences) {
    // 首分句被删除时保留列表符号，否则下一轮会把同一项里留下的外部数字当作内部证据。
    const s = state.missingBullet && raw.trim() && !LIST_ITEM.test(raw) ? '- ' + raw.trimStart() : raw;
    const next = { extCarry: state.extCarry, listLine: state.listLine };
    const marked = classifySentence(s, next);
    let bad = factNumbers(s).filter((n) => !groundNumber(n, ctx));
    if (bad.length && marked && extCtx?.length) bad = bad.filter((n) => !groundNumber(n, extCtx));
    if (bad.length) {
      removed += 1;
      unverified.push(...bad.map(b => b.raw));
      // 分号后仍是同一项的分句。整句结束后不能凭空给下一句补项目符号。
      state.missingBullet = !!state.extCarry && LIST_ITEM.test(s) && /[;；]$/.test(s);
      if (EXTERNAL_MARK.test(s) && LEAD_IN.test(s)) state.extCarry = false;
      if (s.endsWith('\n')) state.listLine = false;
    } else {
      Object.assign(state, next, { missingBullet: false });
      kept.push(s);
    }
  }
  if (!removed) return { text: kept.join(''), removed: 0, flagged: 0, unverified };
  const joined = kept.join('').trim();
  if (joined) return { text: joined, removed, flagged: 0, unverified };
  return { text: `${String(text).trim()}${UNVERIFIED}`, removed: 0, flagged: 1, unverified };
}

/**
 * 递归处理结构化结果里的全部文本字段（枚举/ID/日期类字段跳过）。不改原对象。
 * @returns {{ value: any, removed: number, flagged: number, unverified: string[] }}
 */
function groundStructured(value, contextText) {
  const ctx = contextNumbers(contextText);
  const stats = { removed: 0, flagged: 0, unverified: [] };
  const walk = (v, key) => {
    if (typeof v === 'string') {
      if (SKIP_KEYS.has(key)) return v;
      const r = groundText(v, ctx);
      stats.removed += r.removed; stats.flagged += r.flagged; stats.unverified.push(...r.unverified);
      return r.text;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, x] of Object.entries(v)) o[k] = walk(x, k);
      return o;
    }
    return v;
  };
  const out = walk(value, null);
  return { value: out, ...stats };
}

function verifiedAnswer(answer, evidence) {
  const r = groundText(answer, contextNumbers(evidence));
  return r.flagged ? '回答中的数字无法在可见数据中核实，请查看对应页面的原始数据。' : r.text;
}

module.exports = { groundStructured, groundText, verifiedAnswer, classifySentence, contextNumbers, factNumbers, groundNumber, splitSentences, SENTENCE_BREAK, EXTERNAL_MARK, INTERNAL_CLAIM, UNVERIFIED, _internal: { LIST_ITEM, LEAD_IN } };
