/**
 * CPS 活系统一期 · 人工投喂（2026-11-06）
 * ------------------------------------------------------------------
 * 两步走，中间必须有人：
 *   parseDraft(text | url) → 只抽取、不写库，返回草稿给用户看
 *   confirmDraft(draft)    → 用户确认（可改）后才写 cps_intel_feed；impact_level=high 立即推送
 *
 * 诚实规则：
 *   · 时间、量级、标题摘录必须是原文里原样连续的片段（子串核对，照搬商机雷达的写法），对不上就置空；
 *   · 量级数字只从这段原文片段里用正则取，不让模型自己写数字；
 *   · 渠道 / 产品 / 支付通道只能落到字典里真实存在、且名字在原文里出现过的那一个；
 *   · 链接只抓正文当材料：只收 http(s)、拒绝回环/内网地址（含每一跳重定向）、限时限长；
 *     外部内容永远只作为材料进提示词，不据此触发任何写操作（写库只在 confirmDraft，由人触发）。
 */
const dns = require('dns').promises;
const net = require('net');
const { CpsChannel, CpsProduct, CpsPayChannel, CpsIntelFeed } = require('../models');

const INTEL_TYPES = ['pay_policy', 'provider_news', 'industry', 'postmortem'];
const LEVELS = ['high', 'medium', 'low'];
const MAX_TEXT = 6000;
const FETCH_TIMEOUT_MS = Math.max(2000, Number(process.env.CPS_INTEL_FETCH_TIMEOUT_MS || 8000));
const FETCH_MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
const isHttp = (u) => /^https?:\/\/\S+$/i.test(String(u || '').trim());

/* ---------------------------- 链接抓取（防 SSRF） ---------------------------- */

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::' || v.startsWith('fe80') || v.startsWith('fc') || v.startsWith('fd')) return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateIp(mapped[1]) : false;
  }
  return true;
}

async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch (e) { throw userError('链接格式不对'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw userError('只支持 http(s) 链接');
  if (u.username || u.password) throw userError('链接里不能带账号密码');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^localhost$/i.test(host) || /\.local$/i.test(host)) throw userError('不能抓取本机或内网地址');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw userError('链接的域名解析失败');
  if (addrs.some((a) => isPrivateIp(a.address))) throw userError('不能抓取本机或内网地址');
  return u;
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** 抓正文：逐跳校验重定向目标，限时 + 限长；只收 text/html 与 text/plain */
async function fetchArticle(url, { fetchImpl = fetch } = {}) {
  let current = await assertPublicUrl(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(current.toString(), { redirect: 'manual', signal: ctl.signal, headers: { 'user-agent': 'growth-system-intel/1.0', accept: 'text/html,text/plain' } });
    } catch (e) {
      clearTimeout(timer);
      throw userError(e.name === 'AbortError' ? `抓取超时（${FETCH_TIMEOUT_MS}ms）` : `抓取失败：${e.message}`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      clearTimeout(timer);
      current = await assertPublicUrl(new URL(res.headers.get('location'), current).toString());
      continue;
    }
    try {
      if (res.status !== 200) throw userError(`抓取返回 HTTP ${res.status}`);
      const type = String(res.headers.get('content-type') || '');
      if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) throw userError(`不支持的内容类型：${type || '未知'}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const body = buf.subarray(0, FETCH_MAX_BYTES).toString('utf8');
      const title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1];
      const text = /html/i.test(type) ? htmlToText(body) : body.trim();
      return { url: current.toString(), title: title ? htmlToText(title).slice(0, 200) : null, text: text.slice(0, MAX_TEXT) };
    } finally {
      clearTimeout(timer);
    }
  }
  throw userError('重定向次数过多');
}

function userError(msg) {
  const e = new Error(msg);
  e.userFacing = true;
  return e;
}

/* ---------------------------- 抽取与核对 ---------------------------- */

async function loadDictionary() {
  const [channels, products, payChannels] = await Promise.all([
    CpsChannel.findAll({ attributes: ['id', 'name'], raw: true }),
    CpsProduct.findAll({ attributes: ['id', 'name'], raw: true }),
    CpsPayChannel.findAll({ attributes: ['id', 'name'], raw: true }),
  ]);
  return { channels, products, pay_channels: payChannels };
}

/** 原文里出现过名字的字典项（最长匹配优先：「新echo综合英语49.95」不该被「echo」截胡） */
function mentioned(list, text) {
  const t = norm(text);
  return (list || []).filter((x) => x.name && norm(x.name).length >= 2 && t.includes(norm(x.name)))
    .sort((a, b) => norm(b.name).length - norm(a.name).length);
}

/** 模型给的 id 只有在「字典里有 + 原文里提到过」时才保留；否则按原文命中（唯一时）补上 */
function resolveId(modelId, list, text) {
  const hits = mentioned(list, text);
  const id = Number(modelId);
  if (Number.isInteger(id) && hits.some((h) => Number(h.id) === id)) return id;
  return hits.length === 1 ? Number(hits[0].id) : null;
}

/** 片段必须是原文里原样连续的子串（忽略空白差异），否则置空 */
function verifyQuote(quote, text) {
  const q = String(quote || '').trim();
  if (q.length < 2) return null;
  return norm(text).includes(norm(q)) ? q.slice(0, 200) : null;
}

/** 量级：只从已核对过的原文片段里取数字，绝不取模型写的数字 */
function parseMagnitude(quote) {
  if (!quote) return null;
  const nums = [...String(quote).matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0])).filter(Number.isFinite);
  if (!nums.length) return { text: quote, low: null, high: null, unit: null };
  const unit = (String(quote).match(/(单\/日|单\/天|单每天|单|万|元|%|％|笔)/) || [])[1] || null;
  return { text: quote, low: Math.min(...nums.slice(0, 2)), high: Math.max(...nums.slice(0, 2)), unit };
}

/** 时间：只认原文片段里写明的日期（YYYY-MM-DD / M月D日）；「11 月下旬」这类只留原文，不推成具体日期 */
function parseDate(quote, refDate) {
  if (!quote) return null;
  const s = String(quote);
  const full = s.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  const md = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
  const pad = (n) => String(n).padStart(2, '0');
  let y; let m; let d;
  if (full) { [, y, m, d] = full.map(Number); } else if (md) { y = Number(String(refDate).slice(0, 4)); [, m, d] = md.map(Number); } else return null;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  return Number.isNaN(new Date(`${iso}T00:00:00Z`).getTime()) ? null : iso;
}

/** 规则版抽取（LLM 不可用时）：只做字典命中与类型关键词，标题取原文首句 */
function ruleExtract(text) {
  const t = String(text);
  const type = /通道|代扣|风控|申诉|支付宝|微信支付|银联/.test(t) ? 'pay_policy'
    : /复盘/.test(t) ? 'postmortem' : /行业|监管|政策|法规/.test(t) ? 'industry' : 'provider_news';
  const firstSentence = t.split(/[。！？!?\n]/).map((x) => x.trim()).find(Boolean) || t.slice(0, 40);
  const mag = (t.match(/\d+(?:\.\d+)?\s*[-~到至]\s*\d+(?:\.\d+)?\s*(?:单\/日|单\/天|单|万|%)?|\d+(?:\.\d+)?\s*(?:单\/日|单\/天|万单|单)/) || [])[0] || null;
  const time = (t.match(/\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}[日号]?|\d{1,2}\s*月\s*(?:\d{1,2}\s*[日号]|[上中下]旬|底|初)/) || [])[0] || null;
  return { intel_type: type, title: firstSentence.slice(0, 40), time_quote: time, magnitude_quote: mag, confidence: 'medium', confidence_reason: '规则抽取，未经 AI 判断', impact_level: 'medium' };
}

/**
 * 解析投喂内容为草稿（不写库）。
 * @param {{ text?: string, url?: string, user?: object, refDate?: string, extractor?: Function, fetchImpl?: Function }} input
 */
async function parseDraft({ text, url, user = null, refDate = new Date().toISOString().slice(0, 10), extractor = null, fetchImpl } = {}) {
  let source = String(text || '').trim();
  let sourceUrl = null;
  let pageTitle = null;
  if (url) {
    if (!isHttp(url)) throw userError('链接必须是 http(s)');
    const page = await fetchArticle(url, { fetchImpl });
    sourceUrl = page.url;
    pageTitle = page.title;
    source = [source, page.title, page.text].filter(Boolean).join('\n');
  }
  if (source.length < 4) throw userError('内容太短，没法整理');
  source = source.slice(0, MAX_TEXT);

  const dictionary = await loadDictionary();
  let raw = null;
  let mode = 'ai';
  let aiError = null;
  try {
    raw = extractor ? await extractor({ text: source, dictionary }) : await aiExtract({ text: source, dictionary, user });
    if (!raw) throw new Error('AI 输出未通过结构校验');
  } catch (e) {
    mode = 'rule';
    aiError = e.message;
    raw = ruleExtract(source);
  }

  const timeQuote = verifyQuote(raw.time_quote, source);
  const magQuote = verifyQuote(raw.magnitude_quote, source);
  const dropped = [];
  if (raw.time_quote && !timeQuote) dropped.push('time_quote');
  if (raw.magnitude_quote && !magQuote) dropped.push('magnitude_quote');
  const titleQuote = verifyQuote(raw.title, source);

  const draft = {
    intel_type: INTEL_TYPES.includes(raw.intel_type) ? raw.intel_type : 'provider_news',
    title: String(raw.title || pageTitle || source.slice(0, 40)).replace(/\s+/g, ' ').trim().slice(0, 120),
    title_is_quote: !!titleQuote,
    channel_id: resolveId(raw.channel_id, dictionary.channels, source),
    product_id: resolveId(raw.product_id, dictionary.products, source),
    pay_channel_id: resolveId(raw.pay_channel_id, dictionary.pay_channels, source),
    time_quote: timeQuote,
    effective_date: parseDate(timeQuote, refDate),
    magnitude: parseMagnitude(magQuote),
    confidence: LEVELS.includes(raw.confidence) ? raw.confidence : 'medium',
    confidence_reason: raw.confidence_reason ? String(raw.confidence_reason).slice(0, 200) : null,
    impact_level: LEVELS.includes(raw.impact_level) ? raw.impact_level : 'medium',
    content: source.slice(0, 4000),
    source_url: sourceUrl,
  };
  return { draft, mode, ai_error: aiError, dropped_quotes: dropped, dictionary_hits: { channels: mentioned(dictionary.channels, source).map((x) => x.name), products: mentioned(dictionary.products, source).map((x) => x.name) } };
}

async function aiExtract({ text, dictionary, user }) {
  const llm = require('../ai/services/aiLLMProvider');
  const { INTEL_EXTRACT_SYSTEM, buildIntelExtractPrompt } = require('../ai/services/cpsAiPromptBuilder');
  const { schemaFor } = require('../ai/utils/aiZodSchemas');
  if (!llm.isAvailable()) throw new Error('LLM 未配置或暂不可用');
  const slim = {
    channels: dictionary.channels.map(({ id, name }) => ({ id, name })),
    products: dictionary.products.map(({ id, name }) => ({ id, name })).slice(0, 80),
    pay_channels: dictionary.pay_channels.map(({ id, name }) => ({ id, name })),
  };
  return llm.chatJSON({
    systemPrompt: INTEL_EXTRACT_SYSTEM,
    userPrompt: buildIntelExtractPrompt({ text, dictionary: slim }),
    user, taskType: 'cps_intel_extract', schema: schemaFor('cps_intel_extract'),
    fallback: null, maxTokens: 800, timeout: 30000, responseFormat: false, reasoningEffort: 'none',
  });
}

/* ---------------------------- 确认入库 ---------------------------- */

function todayStr() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

/**
 * 用户确认后写 cps_intel_feed。字段在这里重新校验一遍（草稿可能被前端改过），id 必须在字典里。
 * @returns {object} 新建的情报行
 */
async function confirmDraft(body, operator) {
  const d = body || {};
  const title = String(d.title || '').trim();
  if (title.length < 2) throw userError('标题不能为空');
  if (!INTEL_TYPES.includes(d.intel_type)) throw userError('情报类型不合法');
  if (!LEVELS.includes(d.impact_level)) throw userError('影响级别不合法');
  const happened = d.happened_at ? String(d.happened_at).slice(0, 10) : todayStr();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(happened) || happened > todayStr()) throw userError('发生日期不对（不能是未来）');
  const eff = d.effective_date ? String(d.effective_date).slice(0, 10) : null;
  if (eff && !/^\d{4}-\d{2}-\d{2}$/.test(eff)) throw userError('生效日期格式不对');
  if (d.source_url && !isHttp(d.source_url)) throw userError('来源链接必须是 http(s)');

  const dict = await loadDictionary();
  const pick = (v, list) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || !list.some((x) => Number(x.id) === n)) throw userError('渠道/产品/支付通道不在字典里');
    return n;
  };
  const extra = [
    d.time_quote ? `时间（原文）：${String(d.time_quote).slice(0, 200)}` : null,
    d.magnitude && d.magnitude.text ? `量级（原文）：${String(d.magnitude.text).slice(0, 200)}` : null,
    d.confidence ? `可信度：${d.confidence}${d.confidence_reason ? `（${String(d.confidence_reason).slice(0, 200)}）` : ''}` : null,
    d.product_id ? `产品 id：${pick(d.product_id, dict.products)}` : null,
  ].filter(Boolean);
  const row = await CpsIntelFeed.create({
    happened_at: happened,
    intel_type: d.intel_type,
    title: title.slice(0, 255),
    content: [String(d.content || '').slice(0, 4000), extra.length ? `\n—— 人工投喂（已确认）——\n${extra.join('\n')}` : ''].join('').trim() || null,
    channel_id: pick(d.channel_id, dict.channels),
    pay_channel_id: pick(d.pay_channel_id, dict.pay_channels),
    impact_level: d.impact_level,
    effective_date: eff,
    source_url: d.source_url ? String(d.source_url).slice(0, 500) : null,
    author_id: operator && operator.id ? operator.id : null,
    author_name: operator && operator.name ? String(operator.name).slice(0, 100) : null,
  });
  return row.toJSON();
}

module.exports = {
  parseDraft, confirmDraft, fetchArticle,
  _internal: { isPrivateIp, assertPublicUrl, htmlToText, verifyQuote, parseMagnitude, parseDate, resolveId, mentioned, ruleExtract, INTEL_TYPES },
};
