/**
 * useAIAssistant - 管理 AI 助手状态
 */
import { useState, useCallback, useRef } from 'react';
import { markSeen, shouldShow } from '../utils/seenBadges';
import { useAuth } from './useAuth';
import { canUser } from '../permissions/ability';
import { fetchAIPanel, fetchAIAnalyze, fetchAIChat, fetchAIBriefing, fetchBadgeSummary } from '../services/aiService';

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

export function useAIAssistant() {
  const { user } = useAuth() || {};
  const userId = user?.id;
  const hasAiAccess = canUser(user, 'ai.use');
  const [open, setOpen] = useState(false);
  const [activeMode, setActiveMode] = useState('free_ask');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);
  const [chatHistory, setChatHistory] = useState([]);
  const [badgeData, setBadgeData] = useState({ highRiskCount: 0, unclosedCount: 0, staleCount: 0, totalBadge: 0 });

  // 面板类请求只认最后一次（2026-09-23 v1.101.0）：切模式 / 跑分析 / 生成简报共用 data 与 loading。
  // 快速连点两个模式时，先发的慢响应后到会盖掉新内容，还会把标签页切回旧模式（成功时 setActiveMode），
  // 它的 finally 也会提前关掉新请求的加载态。三者共用一个序号，过期的响应一律丢弃。
  const panelSeq = useRef(0);

  const loadPanel = useCallback(async (mode, currentPage, currentObject) => {
    const seq = ++panelSeq.current;
    setLoading(true);
    try {
      const res = await fetchAIPanel({ mode, currentPage, currentObject });
      if (seq !== panelSeq.current) return;
      if (res.code === 0) {
        setData(res.data);
        setActiveMode(mode);
      } else {
        setData({ headline: res.message || '加载失败，请重试', cards: [], actions: [], mode: 'error' });
      }
    } catch (err) {
      if (seq !== panelSeq.current) return;
      console.error('AI Panel 加载失败:', err);
      setData({ headline: '网络请求失败，请重试', cards: [], actions: [], mode: 'error' });
    } finally {
      if (seq === panelSeq.current) setLoading(false);
    }
  }, []);

  const runAction = useCallback(async (actionKey, currentPage, currentObject) => {
    const seq = ++panelSeq.current;
    setLoading(true);
    try {
      const res = await fetchAIAnalyze({ actionKey, currentPage, currentObject });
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
    // SSE 流式完成回调：把结果（或错误态）推入 chatHistory
    if (streamResult) {
      const isPlain = typeof streamResult === 'string';
      const content = isPlain ? streamResult : (streamResult.content || '');
      const failure = isPlain ? null : (streamResult.error || null);
      const aborted = !isPlain && streamResult.aborted;
      if (content) {
        setChatHistory(prev => [...prev, { role: 'assistant', content, isError: !!failure }]);
      } else if (!aborted) {
        // 一个字都没吐出来：给明确的错误气泡，别留空白让人以为自己没点上
        setChatHistory(prev => [...prev, { role: 'assistant', content: failure || 'AI 没有返回内容，请重试', isError: true }]);
      }
      setLoading(false);
      return;
    }

    // 仅添加用户消息（SSE 模式由 Drawer 的 handleChat 发起）
    if (userOnly) {
      const userMsg = { role: 'user', content: query };
      setChatHistory(prev => [...prev, userMsg]);
      setLoading(true);
      return;
    }

    // 原有同步模式（非 SSE 降级路径）
    setLoading(true);
    const userMsg = { role: 'user', content: query };
    setChatHistory(prev => [...prev, userMsg]);
    try {
      const res = await fetchAIChat({ query, currentPage, currentObject });
      if (res.code === 0) {
        const assistantMsg = { role: 'assistant', content: res.data.answer, sources: res.data.sources, suggestedFollowUps: res.data.suggestedFollowUps, isMock: res.data.isMock };
        setChatHistory(prev => [...prev, assistantMsg]);
        return res.data;
      } else {
        setChatHistory(prev => [...prev, { role: 'assistant', content: res.message || 'AI 分析失败，请稍后重试', isError: true }]);
      }
    } catch (err) {
      console.error('AI 问答失败:', err);
      setChatHistory(prev => [...prev, { role: 'assistant', content: '网络请求超时或失败，请稍后重试', isError: true }]);
    } finally {
      setLoading(false);
    }
  }, []);

  const generateBriefing = useCallback(async (type, currentPage, currentObject) => {
    const seq = ++panelSeq.current;
    setLoading(true);
    try {
      const res = await fetchAIBriefing({ type, currentPage, currentObject });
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

  const openDrawer = useCallback((mode) => {
    if (!hasAiAccess) return;
    setOpen(true);
    if (mode) setActiveMode(mode);
    // 打开即视为看过：数字不变就不再挂在按钮上闪（按账号记，见 AI_BADGE_KEY 注释）
    markSeen(userId, AI_BADGE_KEY, badgeData.totalBadge);
    setBadgeData((b) => ({ ...b, seen: true }));
  }, [badgeData.totalBadge, userId, hasAiAccess]);

  const closeDrawer = useCallback(() => {
    setOpen(false);
  }, []);

  // 切标签页：切到「自由问答」时作废在途的面板请求 —— 否则它回来时 setActiveMode 会把标签页切回去；
  // 作废后它的 finally 不再复位加载态，这里顺手复位，免得问答输入框一直处于「加载中」
  const selectMode = useCallback((mode) => {
    if (mode === 'free_ask') { panelSeq.current += 1; setLoading(false); }
    setActiveMode(mode);
  }, []);

  const visibleBadge = shouldShow(userId, AI_BADGE_KEY, badgeData.totalBadge) ? badgeData.totalBadge : 0;
  return {
    open,
    activeMode,
    loading,
    data,
    chatHistory,
    badgeData: { ...badgeData, totalBadge: visibleBadge },
    MODES,
    loadPanel,
    runAction,
    sendChat,
    generateBriefing,
    refreshBadge,
    openDrawer,
    closeDrawer,
    setActiveMode: selectMode,
  };
}

export default useAIAssistant;
