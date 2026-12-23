/**
 * AI API 服务封装
 */
import { api } from '../hooks/useAuth';

// AI 接口超时不在这里另立一套：useAuth 的请求拦截器对 /ai/ 已统一放宽到 120s。
// 这里以前显式写 30s，反而**绕过**了那条规则（拦截器只在调用方没指定 timeout 时才放宽），
// 而推理模型单次 15-25s 是常态、排队时更久，30s 会把正常回答误判成「网络请求失败」
// （2026-09-02 r7 审计 M-24）。CPS/ASO 洞察显式给 60s，是同一个模型的另一套口径，
// 要改一起改；这里去掉显式值，交回 /ai/ 规则统一管。

/**
 * 获取 AI Panel 数据
 */
export async function fetchAIPanel({ mode = 'today_judgment', currentPage = 'dashboard', currentObject = {} } = {}) {
  const res = await api.post('/ai/panel', { mode, currentPage, currentObject });
  return res;
}

/**
 * AI 分析（快捷动作）
 */
export async function fetchAIAnalyze({ actionKey, currentPage = 'dashboard', currentObject = {} }) {
  const res = await api.post('/ai/analyze', { actionKey, currentPage, currentObject });
  return res;
}

/**
 * AI 自由问答
 */
export async function fetchAIChat({ query, currentPage = 'dashboard', currentObject = {} }) {
  const res = await api.post('/ai/chat', { query, currentPage, currentObject });
  return res;
}

/**
 * AI 生成简报
 */
export async function fetchAIBriefing({ type = 'brief', currentPage = 'dashboard', currentObject = {} }) {
  const res = await api.post('/ai/briefing', { type, currentPage, currentObject });
  return res;
}

/**
 * 获取我的 AI 提醒
 */
export async function fetchPersonalDigest() {
  const res = await api.get('/ai/personal-digest');
  return res;
}

/**
 * AI 提醒已读回写：传条目 id 标单条，不传标本人今天全部
 */
export async function markPersonalDigestRead(itemId) {
  const res = itemId
    ? await api.post(`/ai/personal-digest/items/${itemId}/read`)
    : await api.post('/ai/personal-digest/read-all');
  return res;
}

/**
 * 获取角标数据
 */
export async function fetchBadgeSummary({ currentPage = 'dashboard' } = {}) {
  const res = await api.get('/ai/badge-summary', { params: { currentPage } });
  return res;
}

export function fetchConversations() {
  return api.get('/ai/conversations');
}

export function fetchConversationMessages(id) {
  return api.get(`/ai/conversations/${encodeURIComponent(id)}/messages`);
}

export function deleteConversation(id) {
  return api.delete(`/ai/conversations/${encodeURIComponent(id)}`);
}
