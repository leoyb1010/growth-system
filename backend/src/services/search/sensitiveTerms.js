/**
 * 出网防泄漏词表（联网检索的唯一出口守卫）
 * ------------------------------------------------------------------
 * 任何出网检索的查询词都先过这里：命中全公司的项目名 / 负责人 / 员工姓名 / 登录名，
 * 或带金额、编号类数字，就拒绝外发。检索适配层（webSearchAdapter.search）是最后一道，
 * AI 助理工具与商机雷达都走它。
 *
 * 为什么全库而不是按调用人范围：按范围收窄会让「别的部门项目名 / 同事姓名」直接漏给外部检索服务。
 * 读不到词表时抛错，由调用方按「疑似内部信息」拒绝出网（失败关闭）。
 * 词表缓存 60 秒：一次巡查几十次检索不必每次查库。
 */
const TTL_MS = 60 * 1000;
let cache = { at: 0, terms: null };

const PUNCT = /[\s,，。.、·・\-—_~～:：;；'"“”‘’「」『』`{}()（）[\]【】<>《》/\\|=+*#@!！?？]/g;
/** 零宽字符：插入名字中间不能绕过 */
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
/** 紧凑形式：去掉所有空白与标点（防插空格、换全角符号绕过） */
const compact = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(ZERO_WIDTH, '').replace(PUNCT, '');
/** 保留词边界的归一化：标点/空白变单空格，中英文交界处也切开
 *  （「有道Echo进展」→「有道 echo 进展」），这样纯英文短名既能按整词命中，又不会把「Echo Q4」拼成 echoq4 漏掉 */
const boundary = (s) => String(s || '').toLowerCase().normalize('NFKC')
  .replace(ZERO_WIDTH, '')
  .replace(PUNCT, ' ')
  .replace(/([^\x00-\x7f])([a-z0-9])/g, '$1 $2')
  .replace(/([a-z0-9])([^\x00-\x7f])/g, '$1 $2');

function nameParts(raw) {
  const full = String(raw || '').trim();
  const stripped = full.replace(/^\s*[（(【[].*?[）)】\]]\s*/, ''); // 前导括号备注
  const m = stripped.match(/[（(【[·\s\-—、:：]/);
  const base = m ? stripped.slice(0, m.index).trim() : '';
  return [full, stripped, base];
}

async function loadTerms() {
  if (cache.terms && Date.now() - cache.at < TTL_MS) return cache.terms;
  const { Project, User, Department } = require('../../models');
  const bypass = '联网检索出网防泄漏：全库内部名称核对';
  const [projects, users, depts] = await Promise.all([
    Project.findAll({ attributes: ['name', 'owner_name'], raw: true, systemBypass: bypass }),
    // 停用员工也要拦：离职人员姓名仍是内部信息
    User.findAll({ attributes: ['name', 'username'], raw: true, systemBypass: bypass }),
    Department.findAll({ attributes: ['name'], raw: true, systemBypass: bypass }),
  ]);
  const terms = new Map(); // 紧凑形式 → { exact: 是否只按完整名称匹配（短项目名）, raw: 原词 }
  const add = (s, min, exact = false) => {
    const c = compact(s);
    if (c.length < min) return;
    const raw = String(s || '').trim();
    const prev = terms.get(c);
    // 同一个紧凑形式有多个原词时，保留带分隔符的那个（匹配更宽，失败关闭）
    const keepRaw = prev && !/[.\-_\s]/.test(prev.raw) && /[.\-_\s]/.test(raw) ? raw : (prev ? prev.raw : raw);
    // 同时是项目名和部门名时保留原有项目保护，部门名本身不扩展前缀。
    terms.set(c, { exact: exact && (!prev || prev.exact), raw: keepRaw });
  };
  for (const p of projects) {
    // 完整项目名（含短名）按原规则；拆出来的前缀（分隔符前那段）要 ≥4 字，
    // 且不收年份 / 季度这类公开词——「Q4 渠道拓展」不能把「Q4」变成拦截词
    const [full, stripped, base] = nameParts(p.name);
    add(full, 2, compact(full).length < 4);
    add(stripped, 2, compact(stripped).length < 4);
    if (base && !/^(?:19|20)\d{2}$/.test(base) && !/^q[1-4]$/i.test(base)) add(base, 4);
    for (const part of String(p.owner_name || '').split(/[/、,，\s]+/)) add(part, 2);
  }
  for (const u of users) { add(u.name, 2); add(u.username, 3); }
  // 部门名（≥4 字）按完整名称匹配：不做前缀放宽，避免「用户增长部」把公开词「用户增长」拦掉
  for (const d of depts) add(d.name, 4, true);
  cache = { at: Date.now(), terms: [...terms.entries()] };
  return cache.terms;
}

/**
 * @param {string} q 查询词
 * @param {string} term 词表项（紧凑形式）
 * @param {{exact?: boolean, raw?: string}} meta
 */
function contains(q, term, meta) {
  const exact = !!(meta && meta.exact);
  if (/^[a-z0-9]+$/.test(term)) {
    const c = compact(q);
    // 长的（≥6，如带点的登录名归一化后）：紧凑子串——「kevin chen」「kevinchen2026」都拦得住
    if (term.length >= 6) return c.includes(term);
    // 短的：按词边界，两端只认「字母」（数字紧贴不算：Echo2026 / Alice2026 要拦，leopard 不能误中 Leo）。
    // 只在原名带分隔符的位置允许分隔符（li.wu / li wu / li-wu），不逐字符插——否则「A / B / C」会被 abc 误拦。
    const b = boundary(q);
    const bodies = new Set([term]);
    const parts = boundary((meta && meta.raw) || term).split(/\s+/).filter(Boolean);
    if (parts.length > 1 && parts.every(part => /^[a-z0-9]+$/.test(part))) bodies.add(parts.join('[\\s.\\-_]*'));
    for (const body of bodies) if (new RegExp(`(?<![a-z])${body}(?![a-z])`).test(b)) return true;
    return false;
  }
  const c = compact(q);
  if (c.includes(term)) return true;
  // 查询词是名称的开头（≥4 字）也算命中：只写主干的前半段同样会暴露内部信息。短项目名不做前缀放宽
  return !exact && c.length >= 4 && term.startsWith(c);
}

/** 查询词是否带内部名称。读不到词表时抛错。 */
async function findInternalLeak(q) {
  const terms = await loadTerms();
  for (const [t, meta] of terms) if (contains(q, t, meta)) return true;
  return false;
}

/** 查询词是否带金额 / 编号 / 手机号类数字（年份、日期、普通小数字不算） */
function hasSensitiveNumbers(q) {
  const s = String(q || '').normalize('NFKC');
  if (/[¥￥$€]\s*\d/.test(s)) return true;
  if (/\d+(?:\.\d+)?\s*(?:万|亿|千|百万|元|人民币|rmb|w|k)(?![a-z])/i.test(s)) return true;
  // 先去掉年份（前后都不是数字或千分位逗号），再合并千分位，看是否还有 4 位以上连续数字
  const noYear = s.replace(/(?<![\d,])(?:19|20)\d{2}(?![\d,])/g, ' ');
  return /\d{4,}/.test(noYear.replace(/(\d),(\d)/g, '$1$2'));
}

function resetCache() { cache = { at: 0, terms: null }; }

module.exports = { findInternalLeak, hasSensitiveNumbers, resetCache, _internal: { compact, boundary, nameParts, contains, loadTerms } };
