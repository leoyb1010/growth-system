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
  tavily: async (query) => {
    const r = await postJson('https://api.tavily.com/search', { api_key: KEY, query, max_results: MAX_RESULTS, search_depth: 'basic', include_answer: false });
    if (r.status !== 200 || !r.json) throw new SearchError('SEARCH_HTTP', `联网检索返回 HTTP ${r.status}`);
    return (r.json.results || []).map((x) => ({ title: clean(x.title, 255), url: x.url, snippet: clean(x.content, 800), published: x.published_date || null }));
  },
  // https://open.bochaai.com  POST /v1/web-search（国内可直连）
  bocha: async (query) => {
    const r = await postJson('https://api.bochaai.com/v1/web-search', { query, count: MAX_RESULTS, summary: true, freshness: 'oneYear' }, { Authorization: `Bearer ${KEY}` });
    if (r.status !== 200 || !r.json) throw new SearchError('SEARCH_HTTP', `联网检索返回 HTTP ${r.status}`);
    const pages = r.json?.data?.webPages?.value || [];
    return pages.map((x) => ({ title: clean(x.name, 255), url: x.url, snippet: clean(x.summary || x.snippet, 800), published: x.datePublished || null }));
  },
  // https://serper.dev  POST /search
  serper: async (query) => {
    const r = await postJson('https://google.serper.dev/search', { q: query, num: MAX_RESULTS, gl: 'cn', hl: 'zh-cn' }, { 'X-API-KEY': KEY });
    if (r.status !== 200 || !r.json) throw new SearchError('SEARCH_HTTP', `联网检索返回 HTTP ${r.status}`);
    return (r.json.organic || []).map((x) => ({ title: clean(x.title, 255), url: x.link, snippet: clean(x.snippet, 800), published: x.date || null }));
  },
};

/** 统一检索：返回 [{title,url,snippet,published}]，只保留 http(s) 且有摘要的条目 */
async function search(query) {
  if (!isConfigured()) throw new SearchError('SEARCH_NOT_CONFIGURED', '联网检索未配置', 503);
  const q = clean(query, 200);
  if (q.length < 2) return [];
  const rows = await PROVIDERS[PROVIDER](q);
  const seen = new Set();
  return rows.filter((x) => isHttp(x.url) && x.snippet && !seen.has(x.url) && seen.add(x.url)).slice(0, MAX_RESULTS);
}

module.exports = { isConfigured, configStatus, search, SearchError, _internal: { PROVIDERS, isHttp, clean } };
