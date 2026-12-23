/**
 * 联网检索适配层（商机雷达一期；2026-12 扩到 AI 助理）
 * ------------------------------------------------------------------
 * 唯一的出网检索入口。供应商由 SEARCH_API_PROVIDER 决定（逗号分隔，按顺序尝试），
 * 未配置时 isConfigured() 为 false，上层只用内部来源并如实告诉界面「联网检索未配置」。
 *
 * 畅通保障：
 *  · 多供应商自动切换：前一个超时 / 网络错误 / 429 / 5xx 就换下一个；
 *  · 单供应商可重试 SEARCH_API_RETRIES 次（默认 1）；
 *  · 单次调用总预算 SEARCH_API_BUDGET_MS（默认 25s），预算用尽不再尝试；
 *  · 全部失败抛 SEARCH_UNAVAILABLE，并给管理员发一条节流告警。
 *  key：SEARCH_API_KEY_<供应商大写> 优先；否则第一个供应商用 SEARCH_API_KEY。
 *
 * 约束：
 *  · 不走系统代理（Node fetch 默认不读 HTTP(S)_PROXY），避免 runner 那种代理节点假死；
 *  · 单次超时 SEARCH_API_TIMEOUT_MS（默认 12s），失败抛带 code 的错误，由上层降级；
 *  · 返回统一结构 [{ title, url, snippet, published }]，只收 http(s) 链接；
 *  · 搜索结果是**外部内容**，上层只把它当材料送进提炼，绝不据此触发任何写操作。
 */
const TIMEOUT_MS = Number(process.env.SEARCH_API_TIMEOUT_MS || 12000);
const MAX_RESULTS = Math.min(20, Math.max(3, Number(process.env.SEARCH_API_MAX_RESULTS || 10)));
const RETRIES = Math.min(3, Math.max(0, Number(process.env.SEARCH_API_RETRIES ?? 1)));
const BUDGET_MS = Number(process.env.SEARCH_API_BUDGET_MS || 25000);

class SearchError extends Error {
  constructor(code, message, status = 502, httpStatus = null) {
    super(message); this.code = code; this.status = status; this.httpStatus = httpStatus;
  }
}

const isHttp = (u) => /^https?:\/\/\S+$/i.test(String(u || '').trim());
const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

async function postJson(url, body, headers = {}, timeoutMs = TIMEOUT_MS) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (_) { json = null; }
    return { status: res.status, json };
  } catch (e) {
    throw new SearchError(e.name === 'AbortError' ? 'SEARCH_TIMEOUT' : 'SEARCH_NETWORK', e.name === 'AbortError' ? `联网检索超时（${timeoutMs}ms）` : `联网检索网络错误：${e.message}`);
  } finally { clearTimeout(timer); }
}

function httpError(status) {
  const e = new SearchError('SEARCH_HTTP', `联网检索返回 HTTP ${status}`, 502, status);
  return e;
}

const PROVIDERS = {
  // https://docs.tavily.com  POST /search
  tavily: async (query, opt = {}, key) => {
    // 时间窗（二期）：time_range 取 day/week/month/year，按 days 就近向上取档
    const r = await postJson('https://api.tavily.com/search', { api_key: key, query, max_results: opt.maxResults || MAX_RESULTS, search_depth: 'basic', include_answer: false, ...(opt.days ? { time_range: timeRangeOf(opt.days) } : {}) }, {}, opt.timeoutMs);
    if (r.status !== 200 || !r.json) throw httpError(r.status);
    return (r.json.results || []).map((x) => ({ title: clean(x.title, 255), url: x.url, snippet: clean(x.content, 800), published: x.published_date || null }));
  },
  // https://open.bochaai.com  POST /v1/web-search（国内可直连）
  bocha: async (query, opt = {}, key) => {
    const freshness = { day: 'oneDay', week: 'oneWeek', month: 'oneMonth', year: 'oneYear' }[opt.days ? timeRangeOf(opt.days) : 'year'];
    const r = await postJson('https://api.bochaai.com/v1/web-search', { query, count: opt.maxResults || MAX_RESULTS, summary: true, freshness }, { Authorization: `Bearer ${key}` }, opt.timeoutMs);
    if (r.status !== 200 || !r.json) throw httpError(r.status);
    const pages = r.json?.data?.webPages?.value || [];
    return pages.map((x) => ({ title: clean(x.name, 255), url: x.url, snippet: clean(x.summary || x.snippet, 800), published: x.datePublished || null }));
  },
  // https://serper.dev  POST /search
  serper: async (query, opt = {}, key) => {
    const tbs = opt.days ? { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y' }[timeRangeOf(opt.days)] : undefined;
    const r = await postJson('https://google.serper.dev/search', { q: query, num: opt.maxResults || MAX_RESULTS, gl: 'cn', hl: 'zh-cn', ...(tbs ? { tbs } : {}) }, { 'X-API-KEY': key }, opt.timeoutMs);
    if (r.status !== 200 || !r.json) throw httpError(r.status);
    return (r.json.organic || []).map((x) => ({ title: clean(x.title, 255), url: x.link, snippet: clean(x.snippet, 800), published: x.date || null }));
  },
  // https://exa.ai/docs/reference/search  POST /search（语义检索，摘要取页面正文）
  exa: async (query, opt = {}, key) => {
    const body = { query, type: 'auto', numResults: opt.maxResults || MAX_RESULTS, contents: { text: { maxCharacters: 800 } } };
    if (opt.days) body.startPublishedDate = new Date(Date.now() - Number(opt.days) * 86400000).toISOString();
    const r = await postJson('https://api.exa.ai/search', body, { 'x-api-key': key }, opt.timeoutMs);
    if (r.status !== 200 || !r.json) throw httpError(r.status);
    return (r.json.results || []).map((x) => ({
      title: clean(x.title, 255),
      url: x.url,
      snippet: clean(x.summary || x.text || (Array.isArray(x.highlights) ? x.highlights.join(' ') : ''), 800),
      published: x.publishedDate || null,
    }));
  },
};

/** 配置的供应商链：[{ provider, key }]，没 key 的不入选 */
function providerChain() {
  const list = String(process.env.SEARCH_API_PROVIDER || '').split(',').map((s) => s.trim().toLowerCase()).filter((p) => PROVIDERS[p]);
  const out = [];
  list.forEach((p, i) => {
    const named = String(process.env[`SEARCH_API_KEY_${p.toUpperCase()}`] || '').trim();
    const key = named || (i === 0 ? String(process.env.SEARCH_API_KEY || '').trim() : '');
    if (key) out.push({ provider: p, key });
  });
  return out;
}

function isConfigured() { return providerChain().length > 0; }
function configStatus() {
  const chain = providerChain();
  return { provider: chain[0]?.provider || null, providers: chain.map((c) => c.provider), configured: chain.length > 0 };
}

/** days → 供应商时间档（向上取档：45 天 → year） */
function timeRangeOf(days) {
  const d = Number(days);
  if (!Number.isFinite(d) || d <= 0) return 'year';
  return d <= 1 ? 'day' : d <= 7 ? 'week' : d <= 31 ? 'month' : 'year';
}

// 超时 / 网络错误 / 429 / 5xx 值得重试或换供应商；4xx（除 429）多半是 key 或参数问题，直接跳过
function retryable(err) {
  if (!err) return false;
  if (err.code === 'SEARCH_TIMEOUT' || err.code === 'SEARCH_NETWORK') return true;
  return err.httpStatus === 429 || err.httpStatus >= 500;
}

function dedupe(rows, max) {
  const seen = new Set();
  return rows.filter((x) => isHttp(x.url) && x.snippet && !seen.has(x.url) && seen.add(x.url)).slice(0, max);
}

/**
 * 统一检索：返回 [{title,url,snippet,published}]，只保留 http(s) 且有摘要的条目
 * @param {string} query
 * @param {{days?: number, maxResults?: number, timeoutMs?: number, budgetMs?: number}} opt
 *        days=只要近 N 天的结果（按供应商档位向上取整）；timeoutMs=单次尝试超时；budgetMs=整次调用总预算
 */
async function search(query, opt = {}) {
  const chain = providerChain();
  if (!chain.length) throw new SearchError('SEARCH_NOT_CONFIGURED', '联网检索未配置', 503);
  const q = clean(query, 200);
  if (q.length < 2) return [];
  const max = Math.min(MAX_RESULTS, Math.max(1, Number(opt.maxResults) || MAX_RESULTS));
  const budgetMs = Number(opt.budgetMs) > 0 ? Number(opt.budgetMs) : BUDGET_MS;
  const deadline = Date.now() + budgetMs;
  const reasons = [];
  let tried = 0;
  let anyOk = false; // 至少一个供应商正常应答（200）——「没有结果」不算「不可用」

  for (const { provider, key } of chain) {
    for (let attempt = 0; attempt <= RETRIES; attempt += 1) {
      const left = deadline - Date.now();
      if (left <= 500) { reasons.push('总预算用尽'); break; }
      tried += 1;
      const timeoutMs = Math.min(Number(opt.timeoutMs) > 0 ? Number(opt.timeoutMs) : TIMEOUT_MS, left);
      try {
        const rows = dedupe(await PROVIDERS[provider](q, { days: opt.days, maxResults: max, timeoutMs }, key), max);
        anyOk = true;
        if (rows.length) {
          if (tried > 1) console.warn(`[联网检索] 切换供应商后成功：${provider}（前序失败：${reasons.join('；')}）`);
          return rows;
        }
        reasons.push(`${provider}: 无结果`);
        break; // 空结果不重试，但继续换下一个供应商
      } catch (e) {
        reasons.push(`${provider}: ${e.message}`);
        if (!retryable(e)) break;
      }
    }
  }

  if (anyOk) {
    if (tried > 1) console.warn(`[联网检索] 供应商应答正常但无结果（${reasons.join('；')}）`);
    return [];
  }
  const err = new SearchError('SEARCH_UNAVAILABLE', `联网检索不可用（${reasons.join('；')}）`, 502);
  if (process.env.NODE_ENV !== 'test') {
    require('../adminAlertService').notifyAdmin('web_search_unavailable', '联网检索全部供应商失败', reasons.join('；')).catch(() => {});
  }
  throw err;
}

module.exports = { isConfigured, configStatus, search, SearchError, _internal: { PROVIDERS, isHttp, clean, timeRangeOf, providerChain, retryable } };
