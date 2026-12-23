/**
 * AI 会话存储服务（多轮对话）
 * ------------------------------------------------------------------
 * 按 user_id 严格隔离；回合结束单次写入（user + assistant 两条 + 会话时间戳）。
 * 所有方法都 fail-soft：存储失败只记日志，不影响本轮回答。
 */
const { AiConversation, AiMessage } = require('../../models');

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
  const rows = await AiConversation.findAll({
    where: { user_id: userId },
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

async function findOwnedConversation(conversationId, userId) {
  if (!conversationId || !userId) return null;
  return AiConversation.findOne({ where: { id: conversationId, user_id: userId } });
}

async function getConversationMessages(conversationId, userId, { limit = 60 } = {}) {
  const conv = await findOwnedConversation(conversationId, userId);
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
async function ensureConversation(userId, conversationId, firstQuery) {
  if (conversationId) {
    const owned = await findOwnedConversation(conversationId, userId);
    if (owned) return owned;
  }
  return AiConversation.create({
    user_id: userId,
    title: makeTitle(firstQuery),
    last_message_at: new Date(),
  });
}

/**
 * 追加一轮对话。失败返回 null（不抛）。
 */
async function appendTurn({
  conversationId, userId, userContent, assistantContent,
  sources = [], followUps = [], toolCalls = [],
}) {
  try {
    if (!conversationId || !userId) return null;
    const conv = await findOwnedConversation(conversationId, userId);
    if (!conv) return null;
    const now = new Date();
    await AiMessage.create({
      conversation_id: conv.id,
      user_id: userId,
      role: 'user',
      content: String(userContent || '').slice(0, MAX_CONTENT),
    });
    await AiMessage.create({
      conversation_id: conv.id,
      user_id: userId,
      role: 'assistant',
      content: String(assistantContent || '').slice(0, MAX_CONTENT),
      sources_json: JSON.stringify(sources || []),
      follow_ups_json: JSON.stringify(followUps || []),
      tool_calls_json: JSON.stringify(toolCalls || []),
    });
    await conv.update({ last_message_at: now });
    return conv;
  } catch (err) {
    console.error('[AI会话] 写入失败:', err && err.message);
    return null;
  }
}

async function deleteConversation(conversationId, userId) {
  const conv = await findOwnedConversation(conversationId, userId);
  if (!conv) return false;
  await AiMessage.destroy({ where: { conversation_id: conv.id, user_id: userId } });
  await conv.destroy();
  return true;
}

module.exports = {
  listConversations,
  getConversationMessages,
  ensureConversation,
  appendTurn,
  deleteConversation,
  _internal: { makeTitle, serializeMessage },
};
