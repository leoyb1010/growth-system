/**
 * AI 工具执行器
 * ------------------------------------------------------------------
 * 职责：权限校验（permissions + 工具级额外权限）→ 数据范围（scopeWhere.requestScope + 形态 B 补齐）
 *      → 超时（8s）→ 输出裁剪（data JSON 超过上限就丢弃并标 truncated）→ 统一返回结构。
 * 任何错误都不向外抛：权限不足返回 denied:true，查询失败返回 ok:false（由模型如实说明）。
 */
const { requestScope, scopedWhere } = require('../../utils/scopeWhere');
const { getTool, getHandler, EXTRA_PERMS } = require('./toolRegistry');

// 工具数据里的外部来源（联网网页 web、商机罗盘 compass）：数字核验时只进外部集合
const EXTERNAL_ITEM_SOURCES = new Set(['web', 'compass']);

const TOOL_TIMEOUT_MS = 8000;
const MAX_DATA_CHARS = 4000;

function hasPerm(access, perm) {
  const perms = Array.isArray(access && access.permissions) ? access.permissions : [];
  if (perms.includes('*')) return true;
  const need = Array.isArray(perm) ? perm : [perm];
  return need.some((p) => perms.includes(p));
}

async function enrichScope(req, resourceType) {
  const scope = requestScope(req);
  if (scope.type === 'department' && (resourceType === 'action_item' || resourceType === 'risk_register')) {
    const { User, Project } = require('../../models');
    const users = await User.findAll({ where: { dept_id: scope.deptId }, attributes: ['id'], raw: true });
    scope.deptUserIds = users.map((u) => u.id);
    if (resourceType === 'risk_register') {
      const projects = await Project.findAll({
        where: scopedWhere('project', scope), attributes: ['id'], raw: true,
      });
      scope.deptProjectIds = projects.map((p) => p.id);
    }
  }
  return scope;
}

function trimData(data) {
  // 优先裁剪最长的数组（items/logs 等），保留对象里的汇总字段，而不是整包丢弃
  if (Array.isArray(data)) return data.length > 1 ? data.slice(0, Math.max(1, Math.floor(data.length / 2))) : data;
  if (!data || typeof data !== 'object') return data;
  let bestKey = null;
  let bestLen = 1;
  for (const [k, v] of Object.entries(data)) {
    if (Array.isArray(v) && v.length > bestLen) { bestLen = v.length; bestKey = k; }
  }
  if (!bestKey) return data;
  return { ...data, [bestKey]: data[bestKey].slice(0, Math.max(1, Math.floor(data[bestKey].length / 2))) };
}

function finalize(result, maxChars = MAX_DATA_CHARS) {
  const out = {
    ok: result.ok !== false,
    denied: !!result.denied,
    summary: String(result.summary || '').slice(0, 120),
    data: result.data === undefined ? null : result.data,
    sources: Array.isArray(result.sources) ? result.sources.slice(0, 12) : [],
    truncated: !!result.truncated,
    // 外部来源（联网检索）：数字落地校验时与内部数据分开处理
    ...(result.external === true ? { external: true } : {}),
    // 读过外部内容后本次回答不再联网（只有 web_search 的结果会置位）
    ...(result.blocksWebSearch === true ? { blocksWebSearch: true } : {}),
    // 混合结果：调用方指定哪些文本进内部 / 外部核验集合
    ...(typeof result.groundingText === 'string' ? { groundingText: result.groundingText } : {}),
    ...(typeof result.externalText === 'string' && result.externalText ? { externalText: result.externalText } : {}),
  };
  let trimmed = false;
  try {
    let json = JSON.stringify(out.data);
    let guard = 0;
    while (json && json.length > maxChars && guard < 6) {
      const next = trimData(out.data);
      if (next === out.data) break;
      out.data = next;
      out.truncated = true;
      trimmed = true;
      json = JSON.stringify(out.data);
      guard += 1;
    }
    if (json && json.length > maxChars) {
      out.data = { truncated: true, note: '结果过大已截断，请缩小查询范围' };
      out.truncated = true;
      trimmed = true;
    }
  } catch (_) {
    out.data = null;
  }
  // 核验文本必须按裁剪后的数据重算：被裁掉的记录不能继续充当数字证据。
  // 没裁剪就用 handler 给的文本（它已按来源分好内部 / 外部）；裁剪后按 source 重新分开——
  // 外部来源（联网 web、罗盘 compass）永远不进内部集合，否则外部数字会被当成系统数据复述。
  if (trimmed && (typeof out.groundingText === 'string' || typeof out.externalText === 'string')) {
    try {
      const data = out.data && typeof out.data === 'object' ? out.data : {};
      const items = Array.isArray(data.items) ? data.items.filter((x) => x && typeof x === 'object') : [];
      const slim = (x) => ({ title: x.title, summary: x.summary, action: x.action, source_type: x.source_type || null, source_id: x.source_id || null, project: x.project || null, id: x.id });
      // 外部来源：商机的 web / compass，或 handler 明确标了 external 的条目（如来自外部商机的行动项）
      const isExternal = (x) => x.external === true || EXTERNAL_ITEM_SOURCES.has(x.source);
      if (typeof out.groundingText === 'string') {
        out.groundingText = JSON.stringify({ summary: out.summary, items: items.filter((x) => !isExternal(x)).map(slim), period: data.period || null, daily_brief: data.daily_brief || null });
      }
      if (typeof out.externalText === 'string') {
        const external = items.filter(isExternal).map(slim);
        out.externalText = external.length ? JSON.stringify(external) : '';
      }
    } catch (_) { /* 核验文本重建失败：宁可少给证据 */ out.groundingText = out.summary || ''; out.externalText = ''; }
  }

  return out;
}

async function runTool(name, rawArgs, req) {
  const def = getTool(name);
  const handler = getHandler(name);
  if (!def || !handler) {
    return { ok: false, denied: false, summary: '未知工具', data: { error: 'unknown_tool' }, sources: [], truncated: false };
  }
  if (!hasPerm(req && req.access, def.requiredPerm)) {
    return { ok: false, denied: true, summary: '当前账号无权限', data: { denied: true }, sources: [], truncated: false };
  }
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  if (args.__invalidJson) {
    return { ok: false, denied: false, summary: '工具参数格式错误', data: { error: 'invalid_arguments' }, sources: [], truncated: false };
  }
  const extra = EXTRA_PERMS[name] ? EXTRA_PERMS[name](args) : [];
  for (const p of extra) {
    if (!hasPerm(req && req.access, p)) {
      return { ok: false, denied: true, summary: '当前账号无权限', data: { denied: true }, sources: [], truncated: false };
    }
  }
  let scope;
  try {
    const resourceType = typeof def.scopeResource === 'function' ? def.scopeResource(args) : def.scopeResource;
    scope = await enrichScope(req, resourceType);
  } catch (err) {
    return { ok: false, denied: true, summary: '数据范围受限', data: { denied: true }, sources: [], truncated: false };
  }
  try {
    let timer;
    const timeoutMs = Number(def.timeoutMs) > 0 ? Number(def.timeoutMs) : TOOL_TIMEOUT_MS;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('tool_timeout')), timeoutMs);
      if (timer.unref) timer.unref();
    });
    const result = await Promise.race([
      handler(args, { req, access: req && req.access, user: req && req.user, scope }),
      timeout,
    ]);
    clearTimeout(timer);
    // 工具可声明自己的输出上限（记录较长的工具需要），默认 4000 字符
    return finalize(result, Number(def.maxDataChars) > 0 ? Number(def.maxDataChars) : MAX_DATA_CHARS);
  } catch (err) {
    if (err && err.scopeError) {
      return { ok: false, denied: true, summary: '无权访问该范围', data: { denied: true }, sources: [], truncated: false };
    }
    console.error(`[AI工具] ${name} 失败:`, err && err.message);
    return { ok: false, denied: false, summary: '查询失败', data: { error: 'query_failed' }, sources: [], truncated: false };
  }
}

async function runTools(calls, req) {
  return Promise.all((calls || []).map((c) => runTool(c.name, c.arguments, req)));
}

module.exports = { runTool, runTools, _internal: { hasPerm, finalize } };
