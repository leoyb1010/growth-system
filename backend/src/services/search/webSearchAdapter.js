/**
 * 联网检索适配层（商机雷达一期；2026-12 扩到 AI 助理）
 * ------------------------------------------------------------------
 * 唯一的出网检索入口。供应商由 SEARCH_API_PROVIDER 决定（逗号分隔），未配置时
 * isConfigured() 为 false，上层只用内部来源并如实告诉界面「联网检索未配置」。
 *
 * 畅通保障：
 *  · 多供应商轮转：先每家各试一次，全部失败再进入下一轮重试（默认共 1 + 1 轮），
 *    不会让第一个供应商的超时把预算吃光；
 *  · 单次超时 = min(SEARCH_API_TIMEOUT_MS, 调用方上限, 预算/供应商数，至少 1s)；整次调用总预算
 *    SEARCH_API_BUDGET_MS（默认 25s），预算用尽立即停止；
 *  · 供应商返回的 4xx（除 429）、非 JSON、业务错误码都不重试，直接换下一家；
 *  · 全部供应商都没正常应答才抛 SEARCH_UNAVAILABLE 并给管理员发一条节流告警；
 *    正常应答但没有结果返回空数组（这是「查不到」不是「不可用」）。
 *  key：SEARCH_API_KEY_<供应商大写>；SEARCH_API_KEY 只给配置里的第一家供应商
 *  （按原始位置算，供应商名拼错不会把 key 错发给别家）。
 *
 * 约束：
 *  · 不走系统代理（Node fetch 默认不读 HTTP(S)_PROXY），避免 runner 那种代理节点假死；
 *  · 返回统一结构 [{ title, url, snippet, published }]，只收 http(s) 链接；
 *  · 搜索结果是**外部内容**，上层只把它当材料送进提炼，绝不据此触发任何写操作。
 */
function num(raw, fallback, min, max) {
  const s = String(raw ?? '').trim();
  const n = Number(s);
  if (!s || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
const timeoutMs = () => num(process.env.SEARCH_API_TIMEOUT_MS, 12000, 1000, 120000);
const maxResults = () => Math.round(num(process.env.SEARCH_API_MAX_RESULTS, 10, 3, 20));
const retries = () => Math.round(num(process.env.SEARCH_API_RETRIES, 1, 0, 3));
const budgetMs = () => num(process.env.SEARCH_API_BUDGET_MS, 25000, 2000, 180000);

class SearchError extends Error {
  constructor(code, message, status = 502, httpStatus = null) {
    super(message); this.code = code; this.status = status; this.httpStatus = httpStatus;
  }
}

const isHttp = (u) => /^https?:\/\/\S+$/i.test(String(u || '').trim());
const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

async function postJson(url, body, headers = {}, ms = timeoutMs()) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch (_) { json = null; }
    return { status: res.status, json };
  } catch (e) {
    throw new SearchError(e.name === 'AbortError' ? 'SEARCH_TIMEOUT' : 'SEARCH_NETWORK', e.name === 'AbortError' ? `联网检索超时（${ms}ms）` : `联网检索网络错误：${e.message}`);
  } finally { clearTimeout(timer);
  }
}

// HTTP 200 但不是 JSON（网关返回 HTML 报错页等）：按可重试处理
const badJson = () => new SearchError('SEARCH_BAD_JSON', '联网检索返回非 JSON 响应', 502, 502);
const badShape = (what) => new SearchError('SEARCH_BAD_RESPONSE', `联网检索响应结构异常（${what}）`, 502, 502);
function httpError(status) {
  return new SearchError('SEARCH_HTTP', `联网检索返回 HTTP ${status}`, 502, status);
}
function requireArray(value, what) {
  if (!Array.isArray(value)) throw badShape(what);
  return value;
}

const PROVIDERS = {
  // https://docs.tavily.com  POST /search
  tavily: async (query, opt = {}, key) => {
    // 时间窗（二期）：time_range 取 day/week/month/year，按 days 就近向上取档
    const r = await postJson('https://api.tavily.com/search', { api_key: key, query, max_results: opt.maxResults, search_depth: 'basic', include_answer: false, ...(opt.days ? { time_range: timeRangeOf(opt.days) } : {}) }, {}, opt.timeoutMs);
    if (r.status !== 200) throw httpError(r.status);
    if (!r.json) throw badJson();
    if (r.json.error) throw httpError(Number(r.json.error?.code) >= 400 ? Number(r.json.error.code) : 502);
    return requireArray(r.json.results, 'tavily.results').map((x) => ({ title: clean(x.title, 255), url: x.url, snippet: clean(x.content, 800), published: x.published_date || null }));
  },
  // https://open.bochaai.com  POST /v1/web-search（国内可直连）
  bocha: async (query, opt = {}, key) => {
    const freshness = { day: 'oneDay', week: 'oneWeek', month: 'oneMonth', year: 'oneYear' }[opt.days ? timeRangeOf(opt.days) : 'year'];
    const r = await postJson('https://api.bochaai.com/v1/web-search', { query, count: opt.maxResults, summary: true, freshness }, { Authorization: `Bearer ${key}` }, opt.timeoutMs);
    if (r.status !== 200) throw httpError(r.status);
    if (!r.json) throw badJson();
    // 博查用 HTTP 200 + 业务码表示余额不足 / 鉴权失败 / 限流：必须当错误处理，否则会被当成「没有结果」
    if (r.json.code != null && Number(r.json.code) !== 200) throw httpError(Number(r.json.code) >= 400 ? Number(r.json.code) : 502);
    // 业务码 200 但没有 webPages：正常「查无结果」
    const pages = r.json?.data?.webPages?.value;
    if (pages == null && r.json?.data && typeof r.json.data === 'object') return [];
    return requireArray(pages, 'bocha.webPages').map((x) => ({ title: clean(x.name, 255), url: x.url, snippet: clean(x.summary || x.snippet, 800), published: x.datePublished || null }));
  },
  // https://serper.dev  POST /search
  serper: async (query, opt = {}, key) => {
    const tbs = opt.days ? { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y' }[timeRangeOf(opt.days)] : undefined;
    const r = await postJson('https://google.serper.dev/search', { q: query, num: opt.maxResults, gl: 'cn', hl: 'zh-cn', ...(tbs ? { tbs } : {}) }, { 'X-API-KEY': key }, opt.timeoutMs);
    if (r.status !== 200) throw httpError(r.status);
    if (!r.json) throw badJson();
    // 有 searchParameters 而没有 organic：正常「查无结果」；其余缺字段仍算结构异常
    if (r.json.error) throw httpError(Number(r.json.error?.code) >= 400 ? Number(r.json.error.code) : 502); // 带错误字段的 200 不算「查无结果」
    const organic = r.json.organic;
    if (organic == null && r.json.searchParameters) return [];
    return requireArray(organic, 'serper.organic').map((x) => ({ title: clean(x.title, 255), url: x.link, snippet: clean(x.snippet, 800), published: x.date || null }));
  },
  // https://exa.ai/docs/reference/search  POST /search（语义检索，摘要取页面正文）
  exa: async (query, opt = {}, key) => {
    const body = { query, type: 'auto', numResults: opt.maxResults, contents: { text: { maxCharacters: 800 } } };
    if (opt.days) body.startPublishedDate = new Date(Date.now() - Number(opt.days) * 86400000).toISOString();
    const r = await postJson('https://api.exa.ai/search', body, { 'x-api-key': key }, opt.timeoutMs);
    if (r.status !== 200) throw httpError(r.status);
    if (!r.json) throw badJson();
    if (r.json.error) throw httpError(Number(r.json.error?.code) >= 400 ? Number(r.json.error.code) : 502);
    return requireArray(r.json.results, 'exa.results').map((x) => ({
      title: clean(x.title, 255),
      url: x.url,
      snippet: clean(x.summary || x.text || (Array.isArray(x.highlights) ? x.highlights.join(' ') : ''), 800),
      published: x.publishedDate || null,
    }));
  },
};

/** 各供应商的专用 key（显式读取，便于 env 清单守卫核对） */
function providerKey(p) {
  switch (p) {
    case 'tavily': return process.env.SEARCH_API_KEY_TAVILY;
    case 'exa': return process.env.SEARCH_API_KEY_EXA;
    case 'bocha': return process.env.SEARCH_API_KEY_BOCHA;
    case 'serper': return process.env.SEARCH_API_KEY_SERPER;
    default: return '';
  }
}

const warned = new Set();
function warnOnce(msg) {
  if (warned.has(msg)) return;
  warned.add(msg);
  console.warn(`[联网检索] ${msg}`);
}

/** 配置的供应商链：[{ provider, key }]，没 key 的不入选 */
function providerChain() {
  const list = String(process.env.SEARCH_API_PROVIDER || '').split(',').map((s) => s.trim().toLowerCase());
  const out = [];
  const seen = new Set();
  list.forEach((p, i) => {
    if (!p || seen.has(p)) return;
    seen.add(p);
    if (!PROVIDERS[p]) { warnOnce(`SEARCH_API_PROVIDER 含未知供应商「${p}」，已忽略`); return; }
    const named = String(providerKey(p) || '').trim();
    // 通用 key 只归配置里的第一家（按原始位置算）：第一家拼错时宁可没有供应商，也不把 key 错发给别家
    const key = named || (i === 0 ? String(process.env.SEARCH_API_KEY || '').trim() : '');
    if (key) out.push({ provider: p, key });
    else warnOnce(`供应商 ${p} 未配置 key，已跳过`);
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

// 超时 / 网络错误 / 非 JSON / 响应结构异常 / 429 / 5xx 值得换供应商或重试；
// 其他 4xx 多半是 key 或参数问题，直接跳过该供应商
function retryable(err) {
  if (!err) return false;
  if (['SEARCH_TIMEOUT', 'SEARCH_NETWORK', 'SEARCH_BAD_JSON', 'SEARCH_BAD_RESPONSE'].includes(err.code)) return true;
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
 *        days=只要近 N 天的结果；timeoutMs / budgetMs=调用方上限（与 env 配置取较小值）
 */
async function search(query, opt = {}) {
  const chain = providerChain();
  if (!chain.length) throw new SearchError('SEARCH_NOT_CONFIGURED', '联网检索未配置', 503);
  const q = clean(query, 200);
  if (q.length < 2) return [];
  // 出网前最后一道防泄漏：命中内部名称或金额 / 编号类数字就拒绝外发；词表读不到也拒绝（失败关闭）
  const guard = require('./sensitiveTerms');
  let blocked = null;
  try {
    if (guard.hasSensitiveNumbers(q)) blocked = '查询词含金额或编号类数字';
    else if (await guard.findInternalLeak(q)) blocked = '查询词疑似包含内部名称';
  } catch (e) { blocked = '内部名称词表暂时读不到'; }
  if (blocked) throw new SearchError('SEARCH_BLOCKED', `${blocked}，已拒绝外发，请改用公开信息描述`, 403);
  const max = Math.min(maxResults(), Math.max(1, Number(opt.maxResults) || maxResults()));
  const baseTimeout = Math.min(timeoutMs(), Number(opt.timeoutMs) > 0 ? Number(opt.timeoutMs) : Infinity);
  const total = Math.min(budgetMs(), Number(opt.budgetMs) > 0 ? Number(opt.budgetMs) : Infinity);
  // 多供应商时单次尝试不超过「预算 / 供应商数」（下限 3s），保证后面的供应商都有机会
  // 多供应商时单次尝试不超过「预算 / 供应商数」，保证每家至少有一次机会（预算很小时按预算封顶）
  const perAttempt = chain.length > 1 ? Math.min(Math.floor(total / chain.length), Math.max(1000, baseTimeout)) : baseTimeout;
  const deadline = Date.now() + total;
  const reasons = [];
  const done = new Set(); // 不再尝试的供应商（4xx / 空结果）
  let tried = 0;
  let anyOk = false; // 至少一家正常应答（200 且结构合法）——「没有结果」不算「不可用」

  outer:
  for (let attempt = 0; attempt <= retries(); attempt += 1) {
    for (const { provider, key } of chain) {
      if (done.has(provider)) continue;
      const left = deadline - Date.now();
      if (left <= 500) { reasons.push('总预算用尽'); break outer; }
      tried += 1;
      try {
        const rows = dedupe(await PROVIDERS[provider](q, { days: opt.days, maxResults: max, timeoutMs: Math.min(baseTimeout, perAttempt, left) }, key), max);
        anyOk = true;
        if (rows.length) {
          if (tried > 1) console.warn(`[联网检索] 切换供应商后成功：${provider}（前序：${reasons.join('；')}）`);
          return rows;
        }
        reasons.push(`${provider}: 无结果`);
        done.add(provider);
      } catch (e) {
        reasons.push(`${provider}: ${e.message}`);
        if (!retryable(e)) done.add(provider);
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

module.exports = { isConfigured, configStatus, search, SearchError, _internal: { PROVIDERS, isHttp, clean, timeRangeOf, providerChain, retryable, num } };
