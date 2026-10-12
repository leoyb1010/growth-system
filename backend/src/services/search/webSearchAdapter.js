/**
 * 联网检索适配层（商机雷达一期）
 * ------------------------------------------------------------------
 * 唯一的出网检索入口。供应商由 SEARCH_API_PROVIDER 决定，未配置时 isConfigured() 为 false，
 * 上层只用内部来源（罗盘 / 延展机会 / CPS 情报）并如实告诉界面「联网检索未配置」。
 *
 * 约束：
 *  · 不走系统代理（Node fetch 默认不读 HTTP(S)_PROXY），避免 runner 那种代理节点假死；
 *  · 单次超时 SEARCH_API_TIMEOUT_MS（默认 12s），失败抛带 code 的错误，由上层降级；
 *  · 返回统一结构 [{ title, url, snippet, published }]，只收 http(s) 链接；
 *  · 搜索结果是**外部内容**，上层只把它当材料送进提炼，绝不据此触发任何写操作。
 */
const PROVIDER = String(process.env.SEARCH_API_PROVIDER || '').trim().toLowerCase();
const KEY = String(process.env.SEARCH_API_KEY || '').trim();
const TIMEOUT_MS = Number(process.env.SEARCH_API_TIMEOUT_MS || 12000);
const MAX_RESULTS = Math.min(20, Math.max(3, Number(process.env.SEARCH_API_MAX_RESULTS || 10)));

class SearchError extends Error {
  constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; }
}

function isConfigured() { return !!(PROVIDER && KEY && PROVIDERS[PROVIDER]); }
function configStatus() { return { provider: PROVIDER || null, configured: isConfigured() }; }

const isHttp = (u) => /^https?:\/\/\S+$/i.test(String(u || '').trim());
const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

async function postJson(url, body, headers = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (_) { json = null; }
    return { status: res.status, json };
  } catch (e) {
    throw new SearchError(e.name === 'AbortError' ? 'SEARCH_TIMEOUT' : 'SEARCH_NETWORK', e.name === 'AbortError' ? `联网检索超时（${TIMEOUT_MS}ms）` : `联网检索网络错误：${e.message}`);
  } finally { clearTimeout(timer); }
}

const PROVIDERS = {
  // https://docs.tavily.com  POST /search
  tavily: async (query, opt = {}) => {
    // 时间窗（二期）：time_range 取 day/week/month/year，按 days 就近向上取档
    const r = await postJson('https://api.tavily.com/search', { api_key: KEY, query, max_results: opt.maxResults || MAX_RESULTS, search_depth: 'basic', include_answer: false, ...(opt.days ? { time_range: timeRangeOf(opt.days) } : {}) });
    if (r.status !== 200 || !r.json) throw new SearchError('SEARCH_HTTP', `联网检索返回 HTTP ${r.status}`);
    return (r.json.results || []).map((x) => ({ title: clean(x.title, 255), url: x.url, snippet: clean(x.content, 800), published: x.published_date || null }));
  },
  // https://open.bochaai.com  POST /v1/web-search（国内可直连）
  bocha: async (query, opt = {}) => {
    const freshness = { day: 'oneDay', week: 'oneWeek', month: 'oneMonth', year: 'oneYear' }[opt.days ? timeRangeOf(opt.days) : 'year'];
    const r = await postJson('https://api.bochaai.com/v1/web-search', { query, count: opt.maxResults || MAX_RESULTS, summary: true, freshness }, { Authorization: `Bearer ${KEY}` });
    if (r.status !== 200 || !r.json) throw new SearchError('SEARCH_HTTP', `联网检索返回 HTTP ${r.status}`);
    const pages = r.json?.data?.webPages?.value || [];
    return pages.map((x) => ({ title: clean(x.name, 255), url: x.url, snippet: clean(x.summary || x.snippet, 800), published: x.datePublished || null }));
  },
  // https://serper.dev  POST /search
  serper: async (query, opt = {}) => {
    const tbs = opt.days ? { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y' }[timeRangeOf(opt.days)] : undefined;
    const r = await postJson('https://google.serper.dev/search', { q: query, num: opt.maxResults || MAX_RESULTS, gl: 'cn', hl: 'zh-cn', ...(tbs ? { tbs } : {}) }, { 'X-API-KEY': KEY });
    if (r.status !== 200 || !r.json) throw new SearchError('SEARCH_HTTP', `联网检索返回 HTTP ${r.status}`);
    return (r.json.organic || []).map((x) => ({ title: clean(x.title, 255), url: x.link, snippet: clean(x.snippet, 800), published: x.date || null }));
  },
};

/** days → 供应商时间档（向上取档：45 天 → year） */
function timeRangeOf(days) {
  const d = Number(days);
  if (!Number.isFinite(d) || d <= 0) return 'year';
  return d <= 1 ? 'day' : d <= 7 ? 'week' : d <= 31 ? 'month' : 'year';
}

/**
 * 统一检索：返回 [{title,url,snippet,published}]，只保留 http(s) 且有摘要的条目
 * @param {string} query
 * @param {{days?: number, maxResults?: number}} opt days=只要近 N 天的结果（按供应商档位向上取整）
 */
async function search(query, opt = {}) {
  if (!isConfigured()) throw new SearchError('SEARCH_NOT_CONFIGURED', '联网检索未配置', 503);
  const q = clean(query, 200);
  if (q.length < 2) return [];
  const max = Math.min(MAX_RESULTS, Math.max(1, Number(opt.maxResults) || MAX_RESULTS));
  const rows = await PROVIDERS[PROVIDER](q, { days: opt.days, maxResults: max });
  const seen = new Set();
  return rows.filter((x) => isHttp(x.url) && x.snippet && !seen.has(x.url) && seen.add(x.url)).slice(0, max);
}

module.exports = { isConfigured, configStatus, search, SearchError, _internal: { PROVIDERS, isHttp, clean, timeRangeOf } };
