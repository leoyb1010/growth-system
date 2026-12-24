/**
 * AI 会话存储服务（多轮对话）
 * ------------------------------------------------------------------
 * 按 user_id 严格隔离；回合结束单次写入（user + assistant 两条 + 会话时间戳）。
 * 所有方法都 fail-soft：存储失败只记日志，不影响本轮回答。
 */
const { AiConversation, AiMessage } = require('../../models');
const { writeTx } = require('../../utils/writeTx');
const { accessFingerprint, currentFingerprint } = require('../../utils/accessFingerprint');
/** 旧会话（没有指纹列）视为「不可信」：不读、也不续写。 */
const fingerprintOk = (conv, fp) => !!fp && typeof conv.access_fingerprint === 'string' && conv.access_fingerprint === fp;

const MAX_TITLE = 40;
const MAX_CONTENT = 8000;

function makeTitle(text) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.slice(0, MAX_TITLE) || '新对话';
}

function safeParse(json, fallback) {
  if (!json) return fallback;
  try { return JSON.parse(json); } catch (_) { return fallback; }
}

function serializeMessage(m) {
  return {
    id: m.id,
    role: m.role,
    content: m.content,
    sources: safeParse(m.sources_json, []),
    suggestedFollowUps: safeParse(m.follow_ups_json, []),
    createdAt: m.created_at || m.createdAt || null,
  };
}

async function listConversations(userId, { limit = 30 } = {}) {
  if (!userId) return [];
  const fp = await currentFingerprint(userId);
  if (!fp) return [];
  const rows = await AiConversation.findAll({
    where: { user_id: userId, access_fingerprint: fp },
    order: [['last_message_at', 'DESC'], ['id', 'DESC']],
    limit: Math.min(Math.max(Number(limit) || 30, 1), 100),
    raw: true,
  });
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    lastMessageAt: r.last_message_at,
    createdAt: r.created_at || r.createdAt,
  }));
}

async function findOwnedConversation(conversationId, userId, startedWith) {
  if (!conversationId || !userId) return null;
  const fp = await currentFingerprint(userId);
  if (startedWith !== undefined && fp !== startedWith) return null;
  const conv = await AiConversation.findOne({ where: { id: conversationId, user_id: userId } });
  return conv && fingerprintOk(conv, fp) ? conv : null;
}

async function getConversationMessages(conversationId, userId, { limit = 60, startedWith } = {}) {
  const conv = await findOwnedConversation(conversationId, userId, startedWith);
  if (!conv) return null;
  // 取最近 N 条（倒序取再翻正序），避免长会话只拿到最早的消息
  const rows = (await AiMessage.findAll({
    where: { conversation_id: conv.id, user_id: userId },
    order: [['id', 'DESC']],
    limit: Math.min(Math.max(Number(limit) || 60, 1), 200),
  })).reverse();
  return {
    conversation: { id: conv.id, title: conv.title, lastMessageAt: conv.last_message_at },
    messages: rows.map(serializeMessage),
  };
}

/**
 * 解析或新建会话。conversationId 不属于当前用户时忽略并新建，绝不串号。
 */
async function ensureConversation(userId, conversationId, firstQuery, startedWith, transaction) {
  // 新建和续写都要比较生成前的权限，不能将旧权限下生成的结果重绑到新权限。
  const fp = await currentFingerprint(userId, transaction);
  if (!fp || (startedWith !== undefined && startedWith !== fp)) return null;
  if (conversationId) {
    const owned = await AiConversation.findOne({ where: { id: conversationId, user_id: userId, access_fingerprint: fp }, transaction });
    if (owned) return owned;
  }
  return AiConversation.create({
    user_id: userId,
    title: makeTitle(firstQuery),
    last_message_at: new Date(),
    access_fingerprint: fp,
  }, { transaction });
}

/**
 * 追加一轮对话。失败返回 null（不抛）。
 */
async function appendTurn(turn) {
  try {
    const { conversationId, userId } = turn;
    if (!conversationId || !userId) return null;
    const conv = await findOwnedConversation(conversationId, userId);
    if (!conv) return null;
    return await writeTx(t => writeMessages(conv, turn, t));
  } catch (err) {
    console.error('[AI会话] 写入失败:', err && err.message);
    return null;
  }
}

async function writeMessages(conv, turn, transaction) {
  const owned = { conversation_id: conv.id, user_id: turn.userId };
  await AiMessage.create({
    ...owned, role: 'user', content: String(turn.userContent || '').slice(0, MAX_CONTENT),
  }, { transaction });
  await AiMessage.create({
    ...owned, role: 'assistant', content: String(turn.assistantContent || '').slice(0, MAX_CONTENT),
    sources_json: JSON.stringify(turn.sources || []),
    follow_ups_json: JSON.stringify(turn.followUps || []),
    tool_calls_json: JSON.stringify(turn.toolCalls || []),
  }, { transaction });
  await conv.update({ last_message_at: new Date() }, { transaction });
  return conv;
}

async function deleteConversation(conversationId, userId) {
  const conv = await findOwnedConversation(conversationId, userId);
  if (!conv) return false;
  await AiMessage.destroy({ where: { conversation_id: conv.id, user_id: userId } });
  await conv.destroy();
  return true;
}

async function saveGeneratedTurn({ userId, conversationId, query, startedWith, result }) {
  if (!startedWith) return null;
  try {
    return await writeTx(async transaction => {
      const target = await ensureConversation(userId, conversationId, query, startedWith, transaction);
      if (!target) return null;
      return writeMessages(target, {
        userId, userContent: query, assistantContent: result.text,
        sources: result.sources, followUps: result.suggestedFollowUps, toolCalls: result.toolCalls,
      }, transaction);
    });
  } catch (err) {
    console.error('[AI会话] 本轮未保存:', err.message);
    // 写入失败后重新确认权限，能确认时允许本次展示。不能确认时仍拒绝返回。
    if (await currentFingerprint(userId) !== startedWith) return null;
    return { id: null, unsaved: true };
  }
}

module.exports = {
  listConversations,
  getConversationMessages,
  ensureConversation,
  appendTurn,
  saveGeneratedTurn,
  deleteConversation,
  _internal: { makeTitle, serializeMessage, accessFingerprint, currentFingerprint },
};
