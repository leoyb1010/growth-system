/**
 * POPO 机器人 → AI 助理 2.0 适配层
 * ------------------------------------------------------------------
 * 复用 aiAgentLoopService（只读工具循环 + 数字核验）为非流式回答；
 * 会话按「系统用户 + 会话类型 + 接收方」隔离并落库，30 分钟无新消息自动换新会话。
 * 任何失败返回 null，由 popoBotService 回落原有单轮链路/快捷摘要。
 */
const { sanitizeUserInput } = require('../utils/promptSecurity');

const CONV_TTL_MS = 30 * 60 * 1000;
const MAX_CONV_KEYS = 5000;
const convMap = new Map();

function getConv(key, now = Date.now()) {
  const hit = convMap.get(key);
  if (!hit) return null;
  if (hit.expires <= now) {
    convMap.delete(key);
    return null;
  }
  return hit.id;
}

function setConv(key, id, now = Date.now()) {
  for (const [k, v] of convMap) {
    if (v.expires > now) break;
    convMap.delete(k);
  }
  if (convMap.size >= MAX_CONV_KEYS) convMap.delete(convMap.keys().next().value);
  convMap.set(key, { id, expires: now + CONV_TTL_MS });
}

function convKey(access, message = {}) {
  return `${access?.userId || 0}:${message.chatType || 'private'}:${message.receiver || ''}`;
}

async function ensureDataScope(req) {
  if (req.dataScope && req.dataScope.type) return true;
  try {
    const { applyDataScope } = require('../../middleware/auth');
    let passed = false;
    const res = { status() { return this; }, json() {} };
    await applyDataScope('project')(req, res, () => { passed = true; });
    return passed;
  } catch (_) {
    return false;
  }
}

/**
 * 走 AI 2.0 工具循环回答 POPO 消息。
 * @returns {Promise<string|null>} 纯文本回答（未做 Markdown 清理，由调用方 plainText）；失败/不可用返回 null
 */
async function ask(req, text, message = {}) {
  const llmProvider = require('./aiLLMProvider');
  if (!llmProvider.isAvailable()) return null;
  const access = req && req.access;
  const userId = access && access.userId;
  if (!userId) return null;
  if (!await ensureDataScope(req)) return null;

  const { safe } = sanitizeUserInput(text);
  const query = String(safe || '').trim();
  if (!query) return null;

  const agent = require('./aiAgentLoopService');
  const convSvc = require('./aiConversationService');
  const key = convKey(access, message);

  let convId = getConv(key);
  let history = [];
  if (convId) {
    try {
      const stored = await convSvc.getConversationMessages(convId, userId, { limit: 20 });
      if (stored) history = (stored.messages || []).map((m) => ({ role: m.role, content: m.content }));
      else convId = null;
    } catch (_) { convId = null; }
  }

  const currentUser = {
    id: userId,
    role: access.role,
    deptId: access.deptId,
    dataScopeType: access.dataScopeType,
    dataScopeValue: access.dataScopeValue,
    permissions: access.permissions,
    cpsDataScopeType: access.cpsDataScopeType,
    cpsDataScopeValue: access.cpsDataScopeValue,
    cpsProductIds: access.cpsProductIds,
    cpsCountOnly: access.cpsCountOnly,
    cpsProductScopeInvalid: access.cpsProductScopeInvalid,
  };

  let result;
  let thinking = '';
  try {
    result = await agent.runAgent({
      query,
      history,
      currentPage: 'dashboard',
      currentObject: {},
      currentUser,
      access,
      req,
      userId,
      // POPO 只能发一条文本消息、不能流式：收集思考过程，回复时附一段摘要
      send: (evt) => { if (evt && evt.type === 'thinking' && evt.text) thinking += evt.text; },
    });
  } catch (err) {
    if (err && err.toolsUnsupported) return null;
    console.error('[POPO AI] 工具循环失败，回落旧链路:', err && err.message);
    return null;
  }
  if (!result || !result.text || !result.text.trim()) return null;

  try {
    const target = await convSvc.ensureConversation(userId, convId, query);
    if (target) {
      await convSvc.appendTurn({
        conversationId: target.id,
        userId,
        userContent: query,
        assistantContent: result.text,
        sources: result.sources,
        followUps: result.suggestedFollowUps,
        toolCalls: result.toolCalls,
      });
      setConv(key, target.id);
    }
  } catch (err) {
    console.error('[POPO AI] 会话落库失败（不影响回答）:', err && err.message);
  }

  let out = result.text.trim();
  const brief = thinking.replace(/\s+/g, ' ').trim();
  if (brief) out += `\n\n思考：${brief.length > 200 ? `${brief.slice(0, 199)}…` : brief}`;
  // 外部来源附链接（POPO 侧会把 Markdown 链接压成纯文本，所以直接写「标题 (url)」）
  const refs = (result.sources || []).map((s) => {
    if (!s || !s.title) return '';
    const url = s.type === 'web' && /^https?:\/\//.test(String(s.url || s.id || '')) ? String(s.url || s.id) : '';
    return url ? `${s.title} (${url})` : s.title;
  }).filter(Boolean).slice(0, 3);
  if (refs.length) out += `\n\n来源：${refs.join('、')}`;
  return out;
}

module.exports = {
  ask,
  _internal: { convKey, getConv, setConv, ensureDataScope, reset: () => convMap.clear() },
};
