/**
 * useAIAssistant - 管理 AI 助手状态
 */
import { useState, useCallback, useRef, useEffect } from 'react';
import { markSeen, shouldShow } from '../utils/seenBadges';
import { aiRequestContext } from './useAIContext';
import { useAuth } from './useAuth';
import { canUser } from '../permissions/ability';
import {
  fetchAIPanel, fetchAIAnalyze, fetchAIChat, fetchAIBriefing, fetchBadgeSummary,
  fetchConversations, fetchConversationMessages, deleteConversation as removeConversation,
} from '../services/aiService';

// 角标的「看过即消」记录按账号隔离，键名与侧栏统一走 seenBadges 的 userId 维度。
// 以前写死 markSeen('ai','fab',…)：userId 位置被塞了常量，共用一台浏览器换账号后
// 副驾驶红点会被上一个账号的记录压掉（r7 审计低危项）。
const AI_BADGE_KEY = 'ai:fab';

const MODES = [
  { key: 'free_ask', label: '问我任何问题' },
  { key: 'today_judgment', label: '今日判断' },
  { key: 'risk_closure', label: '风险与闭环' },
  { key: 'briefing_meeting', label: '汇报与周会' },
];

function restoreChat(key, version = 0) {
  const empty = { key, version, conversationId: null, messages: [] };
  if (!key) return empty;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (Array.isArray(saved?.messages) && saved.messages.every(m =>
      ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string')) {
      return { ...empty, conversationId: saved.conversationId ?? null, messages: saved.messages };
    }
  } catch { /* 存储不可用或缓存损坏，仍可使用内存会话 */ }
  return empty;
}

export function useAIAssistant() {
  const { user } = useAuth() || {};
  const userId = user?.id;
  const hasAiAccess = canUser(user, 'ai.use');
  const [open, setOpen] = useState(false);
  const [activeMode, setActiveMode] = useState('free_ask');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);
  const [context, setContext] = useState(null);
  const chatKey = hasAiAccess && userId != null ? `ai_chat:${userId}` : null;
  const [chat, setChat] = useState(() => restoreChat(chatKey));
  const [conversations, setConversations] = useState([]);
  const accountSeq = useRef(0);
  const listSeq = useRef(0);
  const loadSeq = useRef(0);
  const { conversationId, messages: chatHistory, version: chatVersion } = chat;
  // 换号当次渲染就替换会话，避免旧账号消息闪现或被写入新账号缓存。
  if (chat.key !== chatKey) {
    setChat(restoreChat(chatKey, chatVersion + 1));
    setConversations([]);
    setOpen(false);
  }

  useEffect(() => () => {
    ++accountSeq.current;
    ++listSeq.current;
    ++loadSeq.current;
  }, [chatKey]);

  useEffect(() => {
    if (!chatKey) return;
    try {
      if (!chatHistory.length && conversationId == null) sessionStorage.removeItem(chatKey);
      else sessionStorage.setItem(chatKey, JSON.stringify({ conversationId, messages: chatHistory }));
    } catch { /* 隐私模式或存储空间不足 */ }
  }, [chatKey, conversationId, chatHistory]);

  const replaceChat = useCallback((messages, id = null) => {
    ++loadSeq.current;
    setChat(prev => prev.key !== chatKey ? prev : {
      key: chatKey, version: prev.version + 1, conversationId: id, messages,
    });
  }, [chatKey]);

  const newConversation = useCallback(() => replaceChat([]), [replaceChat]);
  const seedChat = useCallback((query, answer, conversationId = null) => {
    if (!hasAiAccess) return;
    replaceChat([{ role: 'user', content: query }, { role: 'assistant', content: answer }], conversationId);
  }, [hasAiAccess, replaceChat]);

  const refreshConversations = useCallback(async () => {
    if (!hasAiAccess) return;
    const seq = ++listSeq.current;
    const res = await fetchConversations();
    if (seq !== listSeq.current) return;
    if (res.code !== 0) throw new Error(res.message || '获取对话失败');
    setConversations(res.data.conversations || []);
  }, [hasAiAccess]);

  const loadConversation = useCallback(async (id) => {
    if (!hasAiAccess) return;
    const seq = ++loadSeq.current;
    const res = await fetchConversationMessages(id);
    if (seq !== loadSeq.current) return;
    if (res.code !== 0) throw new Error(res.message || '加载对话失败');
    replaceChat(res.data.messages || [], id);
  }, [hasAiAccess, replaceChat]);

  const deleteConversation = useCallback(async (id) => {
    if (!hasAiAccess) return;
    const account = accountSeq.current;
    const res = await removeConversation(id);
    if (account !== accountSeq.current) return;
    if (res.code !== 0 || !res.data?.deleted) throw new Error(res.message || '删除对话失败');
    ++listSeq.current;
    setConversations(prev => prev.filter(item => item.id !== id));
    setChat(prev => prev.key === chatKey && prev.conversationId === id
      ? { ...prev, version: prev.version + 1, conversationId: null, messages: [] }
      : prev);
  }, [hasAiAccess, chatKey]);
  const [badgeData, setBadgeData] = useState({ highRiskCount: 0, unclosedCount: 0, staleCount: 0, totalBadge: 0 });

  // 面板类请求只认最后一次（2026-09-23 v1.101.0）：切模式 / 跑分析 / 生成简报共用 data 与 loading。
  // 快速连点两个模式时，先发的慢响应后到会盖掉新内容，还会把标签页切回旧模式（成功时 setActiveMode），
  // 它的 finally 也会提前关掉新请求的加载态。三者共用一个序号，过期的响应一律丢弃。
  const panelSeq = useRef(0);

  const pendingPanel = useRef(null);
  const loadPanel = useCallback(async (mode, currentPage, currentObject) => {
    // 兼容旧版外壳与抽屉同时请求同一面板。不同对象或切换模式后必须重新加载。
    const params = { mode, ...aiRequestContext(currentPage, currentObject) };
    const key = JSON.stringify(params);
    if (pendingPanel.current?.seq === panelSeq.current && pendingPanel.current.key === key) return;
    const seq = ++panelSeq.current;
    pendingPanel.current = { seq, key };
    setActiveMode(mode);
    setLoading(true);
    try {
      const res = await fetchAIPanel(params);
      if (seq !== panelSeq.current) return;
      if (res.code === 0) {
        setData(res.data);
      } else {
        setData({ headline: res.message || '加载失败，请重试', cards: [], actions: [], mode: 'error' });
      }
    } catch (err) {
      if (seq !== panelSeq.current) return;
      console.error('AI Panel 加载失败:', err);
      setData({ headline: '网络请求失败，请重试', cards: [], actions: [], mode: 'error' });
    } finally {
      if (pendingPanel.current?.seq === seq) pendingPanel.current = null;
      if (seq === panelSeq.current) setLoading(false);
    }
  }, []);

  const runAction = useCallback(async (actionKey, currentPage, currentObject) => {
    const seq = ++panelSeq.current;
    setLoading(true);
    try {
      const res = await fetchAIAnalyze({ actionKey, ...aiRequestContext(currentPage, currentObject) });
      if (seq !== panelSeq.current) return;
      if (res.code === 0) {
        setData(res.data);
      } else {
        // 业务错误：显示错误状态而非静默丢弃
        setData({ headline: res.message || '分析失败，请稍后重试', cards: [], actions: [], mode: 'error' });
      }
    } catch (err) {
      if (seq !== panelSeq.current) return;
      console.error('AI 分析失败:', err);
      setData({ headline: '网络请求失败，请检查网络后重试', cards: [], actions: [], mode: 'error' });
    } finally {
      if (seq === panelSeq.current) setLoading(false);
    }
  }, []);

  /**
   * 发送聊天消息
   * @param {string|null} query - 用户问题，null 时表示流式完成后的回调
   * @param {string} currentPage
   * @param {object} currentObject
   * @param {boolean} userOnly - true=仅添加用户消息（SSE模式由Drawer自行管理流式）
   * @param {string|{content:string,error:string|null,aborted?:boolean}} streamResult
   *        SSE 流式的最终结果。**成功和失败都会传**（r7 审计 M-19）：
   *        以前只有拿到非空内容才回调，401/500/超时/首包前断流一律不回调，
   *        loading 就永远停在 true，副驾驶输入框失能到只能刷新整页。
   *        兼容旧签名的纯字符串。
   */
  const sendChat = useCallback(async (query, currentPage, currentObject, userOnly = false, streamResult = null) => {
    if (!hasAiAccess) return;
    // 回调捕获发问时的版本。新建、接力、切换对话或换号后，丢弃迟到的答案。
    const append = (msg, id) => setChat(prev => prev.version !== chatVersion ? prev : {
      ...prev, conversationId: id ?? prev.conversationId, messages: [...prev.messages, msg],
    });
    if (streamResult) {
      const result = typeof streamResult === 'string' ? { content: streamResult } : streamResult;
      if (!result.content && result.aborted) return;
      append({
        role: 'assistant',
        content: result.content || result.error || 'AI 没有返回内容，请重试',
        isError: Boolean(result.error || !result.content),
        error: result.error,
        sources: result.sources,
        suggestedFollowUps: result.followUps ?? result.suggestedFollowUps,
        toolSteps: result.toolSteps,
        thinking: result.thinking || '',
        grounding: result.grounding,
        isMock: result.isMock,
      }, result.conversationId);
      return;
    }

    ++loadSeq.current;
    append({ role: 'user', content: query });
    if (userOnly) return;

    // 原有同步模式（非 SSE 降级路径）
    setLoading(true);
    try {
      const res = await fetchAIChat({ query, ...aiRequestContext(currentPage, currentObject) });
      if (res.code === 0) {
        append({ role: 'assistant', content: res.data.answer, sources: res.data.sources, suggestedFollowUps: res.data.suggestedFollowUps, isMock: res.data.isMock });
        return res.data;
      }
      append({ role: 'assistant', content: res.message || 'AI 分析失败，请稍后重试', isError: true });
    } catch (err) {
      console.error('AI 问答失败:', err);
      append({ role: 'assistant', content: '网络请求超时或失败，请稍后重试', isError: true });
    } finally {
      setLoading(false);
    }
  }, [hasAiAccess, chatVersion]);

  const generateBriefing = useCallback(async (type, currentPage, currentObject) => {
    const seq = ++panelSeq.current;
    setLoading(true);
    try {
      const res = await fetchAIBriefing({ type, ...aiRequestContext(currentPage, currentObject) });
      if (seq !== panelSeq.current) return;
      if (res.code === 0) {
        setData(res.data);
        setActiveMode('briefing_meeting');
      }
    } catch (err) {
      console.error('AI 简报生成失败:', err);
    } finally {
      if (seq === panelSeq.current) setLoading(false);
    }
  }, []);

  const refreshBadge = useCallback(async (currentPage) => {
    if (!hasAiAccess) {
      setBadgeData({ highRiskCount: 0, unclosedCount: 0, staleCount: 0, totalBadge: 0 });
      return;
    }
    try {
      const res = await fetchBadgeSummary({ currentPage });
      if (res.code === 0) {
        setBadgeData(res.data);
      }
    } catch (err) {
      // 静默
    }
  }, [hasAiAccess]);

  // 只切换状态并作废旧面板。由调用方按需触发一次 loadPanel。
  const setMode = useCallback((mode) => {
    ++panelSeq.current;
    setActiveMode(mode);
    setLoading(false);
    setData(null);
  }, []);

  const openDrawer = useCallback((mode, nextContext = null) => {
    if (!hasAiAccess) return;
    setContext(nextContext || null);
    setOpen(true);
    if (mode) setMode(mode);
    // 打开即视为看过：数字不变就不再挂在按钮上闪（按账号记，见 AI_BADGE_KEY 注释）
    markSeen(userId, AI_BADGE_KEY, badgeData.totalBadge);
    setBadgeData((b) => ({ ...b, seen: true }));
  }, [badgeData.totalBadge, userId, hasAiAccess, setMode]);

  const closeDrawer = useCallback(() => {
    setOpen(false);
    setContext(null);
  }, []);

  const visibleBadge = shouldShow(userId, AI_BADGE_KEY, badgeData.totalBadge) ? badgeData.totalBadge : 0;
  return {
    open,
    activeMode,
    loading,
    data,
    context,
    chatHistory,
    chatVersion,
    conversationId,
    conversations,
    newConversation,
    seedChat,
    loadConversation,
    refreshConversations,
    deleteConversation,
    badgeData: { ...badgeData, totalBadge: visibleBadge },
    MODES,
    loadPanel,
    runAction,
    sendChat,
    generateBriefing,
    refreshBadge,
    openDrawer,
    closeDrawer,
    setMode,
    setActiveMode: setMode,
  };
}

export default useAIAssistant;
