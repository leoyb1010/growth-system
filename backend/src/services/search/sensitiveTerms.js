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

const PUNCT = /[\s,，。.、·・\-—_~～:：;；'"“”‘’()（）[\]【】<>《》/\\|+*#@!！?？]/g;
/** 紧凑形式：去掉所有空白与标点（防插空格、换全角符号绕过） */
const compact = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(PUNCT, '');
/** 分词形式：标点变空格，保留英文单词边界（纯英文名按整词匹配，「Leo」不能挡住 leopard） */
const words = (s) => String(s || '').toLowerCase().normalize('NFKC').replace(PUNCT, ' ').split(/\s+/).filter(Boolean);

function nameParts(raw) {
  const full = String(raw || '').trim();
  const stripped = full.replace(/^\s*[（(【[].*?[）)】\]]\s*/, ''); // 前导括号备注
  const m = stripped.match(/[（(【[·\s\-—、:：]/);
  const base = m ? stripped.slice(0, m.index).trim() : '';
  return [full, stripped, base];
}

async function loadTerms() {
  if (cache.terms && Date.now() - cache.at < TTL_MS) return cache.terms;
  const { Project, User } = require('../../models');
  const bypass = '联网检索出网防泄漏：全库内部名称核对';
  const [projects, users] = await Promise.all([
    Project.findAll({ attributes: ['name', 'owner_name'], raw: true, systemBypass: bypass }),
    User.findAll({ where: { status: 'active' }, attributes: ['name', 'username'], raw: true, systemBypass: bypass }),
  ]);
  const terms = new Map(); // 紧凑形式 → 是否只按完整名称匹配（短项目名）
  const add = (s, min, exact = false) => { const c = compact(s); if (c.length >= min) terms.set(c, exact && c.length < 4); };
  for (const p of projects) {
    // 项目名：≥4 字按原规则；2–3 字的短名按完整名称匹配（compact 子串，不做前缀放宽）
    for (const part of nameParts(p.name)) add(part, 2, true);
    for (const part of String(p.owner_name || '').split(/[/、,，\s]+/)) add(part, 2);
  }
  for (const u of users) { add(u.name, 2); add(u.username, 3); }
  cache = { at: Date.now(), terms: [...terms.entries()] };
  return cache.terms;
}

function contains(q, term, exact) {
  const c = compact(q);
  if (/^[a-z0-9]+$/.test(term)) {
    // 纯英文 / 数字：短的按整词（姓名「Al」不能挡住 algorithm）；长的按紧凑子串（「kevin chen」也能命中）
    return term.length >= 6 ? c.includes(term) : words(q).includes(term);
  }
  if (c.includes(term)) return true;
  // 查询词是名称的开头（≥4 字）也算命中：只写主干的前半段同样会暴露内部信息。短项目名不做前缀放宽
  return !exact && c.length >= 4 && term.startsWith(c);
}

/** 查询词是否带内部名称。读不到词表时抛错。 */
async function findInternalLeak(q) {
  const terms = await loadTerms();
  for (const [t, exact] of terms) if (contains(q, t, exact)) return true;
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

module.exports = { findInternalLeak, hasSensitiveNumbers, resetCache, _internal: { compact, words, nameParts, contains, loadTerms } };
