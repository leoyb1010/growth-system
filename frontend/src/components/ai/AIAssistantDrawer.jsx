import SurfaceModal from '../ui/SurfaceModal';
import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { Divider, Tag, Button, Space, message } from 'antd';
import PanelModal from '../ui/PanelModal';
import { useNavigate } from 'react-router-dom';

import AITabHeader from './AITabHeader';
import AIInsightCard from './AIInsightCard';
import AIActionList from './AIActionList';
import AIChatInput from './AIChatInput';
import AIEmptyState from './AIEmptyState';
import AIMarkdownContent from './AIMarkdownContent';
import useAIContext from '../../hooks/useAIContext';
import useAIStream from '../../hooks/useAIStream';
import { api } from '../../hooks/useAuth';
import LedgerIcon from '../ui/LedgerIcon';

const CONTEXT_QUICK_PROMPTS = [
  { label: '解释变化', build: (ctx) => `关于【${ctx}】：请解释近期核心指标或进度的变化原因` },
  { label: '下一步动作', build: (ctx) => `关于【${ctx}】：请给出接下来最优先的可执行下一步动作` },
  { label: '整理周报文案', build: (ctx) => `关于【${ctx}】：请按结论先行整理一段可直接放入周报的精炼文案` },
];

/**
 * AI 可操作 Action 卡片
 * 每个可执行操作都有确认按钮 + 二次确认 Modal
 */
function AIActionCard({ action, onExecute }) {
  const [confirming, setConfirming] = useState(false);
  const [executing, setExecuting] = useState(false);

  const iconMap = {
    view_project: <LedgerIcon name="arrowRight" />,
    navigate_to: <LedgerIcon name="arrowRight" />,
    flag_risk: <LedgerIcon name="warnCircle" style={{ color: 'var(--down)' }} />,
    create_note: <LedgerIcon name="bolt" />,
    set_reminder: <LedgerIcon name="checkCircle" />,
    export_summary: <LedgerIcon name="copy" />,
  };

  const handleExecute = () => {
    if (action.confirmRequired) {
      setConfirming(true);
    } else {
      doExecute();
    }
  };

  const doExecute = async () => {
    setConfirming(false);
    setExecuting(true);
    try {
      await onExecute(action);
    } finally {
      setExecuting(false);
    }
  };

  return (
    <>
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '8px 12px',
        marginBottom: 6,
        background: 'var(--surface1)',
        borderRadius: 'var(--r-ctl)',
        border: '1px solid var(--line)',
      }}>
        <span style={{ fontSize: 'var(--fs-3)', flexShrink: 0 }}>{iconMap[action.key] || ''}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 'var(--fs-4)', fontWeight: 500, color: 'var(--ink)' }}>{action.label}</div>
          {action.desc && <div style={{ fontSize: 'var(--fs-6)', color: 'var(--dim)', marginTop: 1 }}>{action.desc}</div>}
        </div>
        <Button
          size="small"
          type="primary"
          ghost
          loading={executing}
          onClick={handleExecute}
          style={{ flexShrink: 0 }}
          className="ui-control">
          执行
        </Button>
      </div>
      <SurfaceModal
        title="确认操作"
        open={confirming}
        onOk={doExecute}
        onCancel={() => setConfirming(false)}
        okText="确认执行"
        cancelText="取消"
        okButtonProps={{ danger: action.key === 'flag_risk' }}
        width={400}
      >
        <div style={{ fontSize: 'var(--fs-4)', lineHeight: 1.6 }}>
          {action.confirmMessage || `确认执行「${action.label}」？`}
        </div>
      </SurfaceModal>
    </>
  );
}

function ToolSteps({ steps, streaming = false }) {
  if (!steps?.length) return null;
  return (
    <details className="ai-tool-steps" open={streaming}>
      <summary>数据查询 · {steps.length} 项</summary>
      {steps.map(step => (
        <div key={step.id}>
          {step.status === 'running'
            ? streaming ? `正在查询：${step.label}…` : `已中止 · ${step.label}`
            : step.status === 'denied' ? `无权限 · ${step.summary || step.label}`
              : step.status === 'error' ? `查询失败 · ${step.summary || step.label}`
                : `✓ ${step.label}${step.summary ? ' · ' + step.summary : ''}`}
        </div>
      ))}
    </details>
  );
}

function ThinkingBlock({ text, open = false }) {
  if (!text) return null;
  return (
    <details className="ai-tool-steps ai-thinking" open={open}>
      <summary>思考过程</summary>
      <div>{text}</div>
    </details>
  );
}

const sourceRoutes = new Map([
  ['kpi', '/kpis'], ['cps', '/cps'], ['aso', '/aso'],
  ['forecast', '/forecast'], ['weekly_report', '/weekly-reports'],
  ['weekly_insight', '/insights'], ['monthly_task', '/monthly-tasks'], ['achievement', '/achievements'],
]);

function AnswerDetails({ msg, onNavigate, onAsk }) {
  const { flagged = 0, removed = 0 } = msg.grounding || {};
  return (
    <>
      {(flagged > 0 || removed > 0) && (
        <div className="ai-grounding">
          {[flagged > 0 && `${flagged} 处数字未在数据中核对`, removed > 0 && `已移除 ${removed} 句未核实内容`].filter(Boolean).join('，')}
        </div>
      )}
      {msg.sources?.length > 0 && (
        <div className="ai-msg-sources">
          <span>来源</span>
          {msg.sources.map(({ type, id, title }, i) => {
            // 联网检索来源：外部链接，新窗口打开
            if (type === 'web' && typeof id === 'string' && /^https?:\/\//.test(id)) {
              return <a key={i} className="ai-cite" href={id} target="_blank" rel="noopener noreferrer">{title} ↗</a>;
            }
            const path = type === 'project' && id != null
              ? `/projects?projectId=${encodeURIComponent(id)}` : sourceRoutes.get(type);
            return path
              ? <button key={i} type="button" className="ai-cite" onClick={() => onNavigate(path)}>{title}</button>
              : <span key={i} className="ai-cite">{title}</span>;
          })}
        </div>
      )}
      {onAsk && msg.suggestedFollowUps?.length > 0 && (
        <div className="ai-msg-sources">
          {msg.suggestedFollowUps.map((q, i) => (
            <button key={i} type="button" className="ai-cite ai-follow" onClick={() => onAsk(q)}>
              {q} <LedgerIcon name="arrowRight" />
            </button>
          ))}
        </div>
      )}
    </>
  );
}

function ConversationList({ items, activeId, onRefresh, onLoad, onDelete }) {
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [confirmId, setConfirmId] = useState(null);
  const run = async (action) => {
    setBusy(true);
    setError('');
    try {
      await action();
      setConfirmId(null);
    } catch {
      setError('操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { run(onRefresh); }, [onRefresh]);
  return (
    <div className="ai-history" aria-busy={busy}>
      {busy && <div role="status">正在加载…</div>}
      {error && <div role="alert">{error} <Button type="link" size="small" onClick={() => run(onRefresh)}>刷新</Button></div>}
      {!busy && !error && !items.length && '暂无历史对话'}
      {items.map(item => (
        <div key={item.id}>
          <button type="button" className="ai-history-title" disabled={busy} aria-current={item.id === activeId}
            onClick={() => run(() => onLoad(item.id))}>{item.title || '未命名对话'}</button>
          {confirmId === item.id ? (
            <>
              <Button size="small" danger disabled={busy} onClick={() => run(() => onDelete(item.id))}>确认删除</Button>
              <Button size="small" type="text" disabled={busy} onClick={() => setConfirmId(null)}>取消</Button>
            </>
          ) : (
            <Button size="small" type="text" aria-label={`删除对话：${item.title}`} icon={<LedgerIcon name="trash" />}
              disabled={busy} onClick={() => setConfirmId(item.id)} />
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * AI 助手侧边栏
 * V7: 增强存在感 + 可操作输出 + 上下文感知
 */
export default function AIAssistantDrawer({
  open,
  onClose,
  activeMode,
  loading,
  data,
  chatHistory = [],
  chatVersion,
  conversationId,
  conversations = [],
  onNewConversation,
  onLoadConversation,
  onDeleteConversation,
  onRefreshConversations,
  context: contextProp,
  onModeChange,
  onAction,
  onChat,
  onSendMessage,
  onLoadPanel,
}) {
  const aiContext = useAIContext() || {};
  const context = contextProp || aiContext;
  const currentPage = context?.currentPage || aiContext.currentPage;
  const currentObject = context?.currentObject || aiContext.currentObject;
  const contextLabel = context?.contextLabel || currentObject?.contextLabel || '';
  const navigate = useNavigate();
  const [rawExpanded, setRawExpanded] = useState(false);
  const [actionResults, setActionResults] = useState([]);
  const { streamChat, content: streamContent, isStreaming, toolSteps, thinking: streamThinking, sources: streamSourcesRaw, abort } = useAIStream();
  const streamSources = React.useMemo(() => (streamSourcesRaw || []).filter((s) => s?.type === 'web').map((s) => s.id), [streamSourcesRaw]);
  const [showHistory, setShowHistory] = useState(false);
  const [wide, setWide] = useState(() => {
    try { return localStorage.getItem('ai_wide') === '1'; } catch { return false; }
  });
  const toggleWide = () => {
    setWide(!wide);
    try { localStorage.setItem('ai_wide', wide ? '0' : '1'); } catch { /* 本地偏好不可写 */ }
  };
  const chatScrollRef = useRef(null);
  const [followingChat, setFollowingChat] = useState(true);
  const previousVersion = useRef(chatVersion);
  useEffect(() => {
    if (previousVersion.current === chatVersion) return;
    previousVersion.current = chatVersion;
    abort?.();
    setShowHistory(false);
    setFollowingChat(true);
  }, [chatVersion, abort]);

  // 仅跟随当前聊天容器。流式输出直接更新位置，避免每个分片重启平滑滚动。
  useEffect(() => { setFollowingChat(true); }, [open, activeMode]);
  useEffect(() => {
    const box = chatScrollRef.current;
    if (open && activeMode === 'free_ask' && followingChat && box) {
      box.scrollTop = box.scrollHeight;
    }
  }, [open, activeMode, followingChat, chatHistory, streamContent, isStreaming, toolSteps]);

  const trackChatScroll = (event) => {
    const box = event.currentTarget;
    setFollowingChat(box.scrollHeight - box.clientHeight - box.scrollTop <= 32);
  };

  // 打开时自动加载 —— 已有请求在途（「准备周会」「AI 简报」是先发分析、再开抽屉）就不再补发：
  // 面板类请求只认最后一次（useAIAssistant 的 panelSeq），这里补发会把那条分析当成过期丢掉（2026-09-23）
  useEffect(() => {
    if (open && !data && !loading && activeMode !== 'free_ask') {
      onLoadPanel?.(activeMode, currentPage, currentObject);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在打开的那一刻补拉一次；切模式由 handleModeChange 统一拉一次
  }, [open]);

  // 模式切换时统一由 Drawer 触发一次 onLoadPanel（Layout 侧 onModeChange 仅切状态，避免重复请求）
  const handleModeChange = useCallback((mode) => {
    onModeChange?.(mode);
    if (mode !== 'free_ask') {
      onLoadPanel?.(mode, currentPage, currentObject);
    }
  }, [currentPage, currentObject, onLoadPanel, onModeChange]);

  // 快捷动作
  const handleAction = useCallback((action) => {
    if (action.mode && action.mode !== activeMode) {
      onModeChange?.(action.mode);
    }
    onAction?.(action.key, currentPage, currentObject);
  }, [activeMode, currentPage, currentObject, onAction, onModeChange]);

  // 可操作 Action 执行
  const handleActionExecute = useCallback(async (action) => {
    try {
      const res = await api.post('/ai/action', {
        actionKey: action.key,
        params: action.params || {},
      });
      if (res.code === 0) {
        const result = res.data;
        setActionResults(prev => [...prev, { action, result, time: new Date() }]);
        if (result.type === 'navigate') {
          message.success(`正在跳转: ${result.path}`);
          setTimeout(() => {
            navigate(result.path);
          }, 500);
        } else {
          message.success(`操作「${action.label}」已执行`);
        }
      } else {
        message.error(res.message || '操作执行失败');
      }
    } catch (err) {
      message.error('操作执行失败，请稍后重试');
    }
  }, [navigate]);

  // 自由问答 — SSE 流式（透传第 3 参 currentObject）
  const sendChatCallback = onChat || onSendMessage;
  const handleChat = useCallback(async (query) => {
    if (isStreaming || !query) return;
    setFollowingChat(true);
    setShowHistory(false);
    const messages = chatHistory.filter(m => !m.isError && !m.error).slice(-6)
      .map(({ role, content }) => ({ role, content }));
    sendChatCallback?.(query, currentPage, currentObject, true);
    let result;
    try {
      result = await streamChat(query, currentPage, currentObject, { messages, conversationId });
    } catch (e) {
      result = { content: '', error: e?.message || 'AI 请求失败，请重试' };
    }
    sendChatCallback?.(null, currentPage, currentObject, false, result);
  }, [currentPage, currentObject, isStreaming, streamChat, sendChatCallback, chatHistory, conversationId]);

  const handleQuickContextPrompt = useCallback((item) => {
    if (isStreaming || !contextLabel) return;
    if (activeMode !== 'free_ask') {
      onModeChange?.('free_ask');
    }
    handleChat(item.build(contextLabel));
  }, [activeMode, contextLabel, handleChat, isStreaming, onModeChange]);

  // 复制内容
  const handleCopy = useCallback((text) => {
    navigator.clipboard?.writeText(text).then(() => {
      message.success('已复制到剪贴板');
    }).catch(() => {
      message.error('复制失败');
    });
  }, []);

  // 刷新
  const handleRefresh = useCallback(() => {
    onLoadPanel?.(activeMode, currentPage, currentObject);
  }, [activeMode, currentPage, currentObject, onLoadPanel]);

  // 页面名称映射
  const pageNameMap = {
    dashboard: '经营主控台', week: '本周管理', kpis: '指标与目标',
    projects: '项目推进', weekly_reports: '周报复盘',
    monthly_tasks: '月度任务', achievements: '季度成果',
    forecast: '经营预测', cps: '连包投流', aso: 'ASO 优化', insights: '经营闭环',
  };

  return (
    <PanelModal
      title={null}
      onClose={onClose}
      open={open}
      width={wide ? 960 : 560}
      destroyOnClose={false}
      closable={false}
      className={wide ? 'ai-modal ai-modal-wide' : 'ai-modal'}
    >
      {/* 头部：白底、墨字、一条发丝线 */}
      <div className="ai-head">
        <div className="ai-head-row">
          <div className="ai-head-id">
            <span className="ai-head-mark"><LedgerIcon name="agent" /></span>
            <div>
              <div className="ai-head-title">AI 业务副驾驶</div>
              <div className="ai-head-sub">当前页面：{pageNameMap[currentPage] || '总览'}</div>
            </div>
          </div>
          <Space size={2}>
            {activeMode === 'free_ask' && onRefreshConversations && (
              <Button type="text" size="small" disabled={isStreaming} aria-label="历史对话" title="历史对话"
                aria-expanded={showHistory} icon={<LedgerIcon name="history" />} onClick={() => setShowHistory(!showHistory)} />
            )}
            {activeMode === 'free_ask' && (
              <Button type="text" size="small" onClick={() => {
                setShowHistory(false);
                onNewConversation?.();
              }}>新对话</Button>
            )}
            <Button type="text" size="small" className="ai-width-toggle" aria-pressed={wide}
              onClick={toggleWide}>{wide ? '收窄' : '宽屏'}</Button>
            {activeMode !== 'free_ask' && (
              <Button type="text" size="small" icon={<LedgerIcon name="refresh" />} onClick={handleRefresh}
                loading={loading} aria-label="刷新" className="ui-control" />
            )}
            <Button type="text" size="small" icon={<LedgerIcon name="close" />} onClick={onClose} aria-label="关闭" className="ui-control" />
          </Space>
        </div>

        {contextLabel && (
          <div style={{
            marginTop: 10,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 6,
          }}>
            <span style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '2px 8px',
              background: 'var(--surface1)',
              border: '1px solid var(--line)',
              borderRadius: 'var(--r-ctl)',
              fontSize: 'var(--fs-6)',
              color: 'var(--dim)',
              maxWidth: '100%',
            }}>
              <span>当前上下文：</span>
              <strong style={{ color: 'var(--ink)', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {contextLabel}
              </strong>
            </span>
            {CONTEXT_QUICK_PROMPTS.map((item) => (
              <button
                key={item.label}
                type="button"
                disabled={isStreaming}
                onClick={() => handleQuickContextPrompt(item)}
                style={{
                  appearance: 'none',
                  padding: '2px 8px',
                  background: 'var(--surface1)',
                  border: '1px solid var(--line)',
                  borderRadius: 'var(--r-ctl)',
                  fontSize: 'var(--fs-6)',
                  color: 'var(--dim)',
                  fontFamily: 'inherit',
                  cursor: isStreaming ? 'not-allowed' : 'pointer',
                  opacity: isStreaming ? 0.55 : 1,
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}

        {data?.headline && (
          <div className="ai-headline">
            {data.headline}
            {data.isMock && <Tag style={{ marginLeft: 8 }}>规则分析（非 AI）</Tag>}
          </div>
        )}
      </div>

      {/* Tab 切换 */}
      <div style={{ borderBottom: '1px solid var(--line)' }}>
        <AITabHeader activeMode={activeMode} onModeChange={handleModeChange} />
      </div>

      {open && activeMode === 'free_ask' && showHistory && (
        <ConversationList items={conversations} activeId={conversationId} onRefresh={onRefreshConversations}
          onLoad={async id => { await onLoadConversation(id); setShowHistory(false); }}
          onDelete={onDeleteConversation} />
      )}

      {/* 内容区 */}
      <div ref={chatScrollRef} onScroll={activeMode === 'free_ask' ? trackChatScroll : undefined}
        style={{ flex: 1, overflow: 'auto', padding: '12px 14px' }}>
        {activeMode !== 'free_ask' && loading && !data && <AIEmptyState type="loading" />}

        {activeMode !== 'free_ask' && data && (
          <>
            {/* 结构化卡片模式 */}
            {data.cards?.length > 0 && (
              <>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', fontWeight: 500, marginBottom: 8 }}>洞察</div>
                {data.cards.map((card, i) => (
                  <AIInsightCard key={card.id || i} card={card} onAction={handleAction} />
                ))}
              </>
            )}

            {/* 简报/议程模式 */}
            {(data.sections?.length > 0 || data.content) && !data.cards?.length && (
              <div>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', fontWeight: 500, marginBottom: 8 }}>分析</div>
                {data.title && (
                  <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', marginBottom: 10, color: 'var(--ink)' }}>
                    {data.title}
                  </div>
                )}
                {data.sections?.map((section, i) => (
                  <div key={i} style={{ marginBottom: 10 }}>
                    <div style={{ fontWeight: 600, fontSize: 'var(--fs-4)', color: 'var(--ink)', marginBottom: 4 }}>
                      {section.title}
                    </div>
                    <div style={{
                      background: 'var(--sunk)',
                      borderRadius: 0,
                      padding: '8px 12px',
                    }}>
                      <AIMarkdownContent content={section.content} />
                    </div>
                  </div>
                ))}
                {data.content && !data.sections?.length && (
                  <div style={{
                    background: 'var(--sunk)',
                    borderRadius: 0,
                    padding: '10px 12px',
                    position: 'relative',
                  }}>
                    <Button
                      type="text"
                      size="small"
                      icon={<LedgerIcon name="copy" />}
                      onClick={() => handleCopy(data.content)}
                      style={{ position: 'absolute', top: 4, right: 4, fontSize: 'var(--fs-5)' }}
                      className="ui-control" />
                    <AIMarkdownContent content={data.content} />
                  </div>
                )}
              </div>
            )}

            {/* 置信度：墨色阶次保证双主题 AA 对比度 + 等宽数字 */}
            {typeof data.confidence === 'number' && (
              <div style={{
                marginTop: 8,
                fontSize: 'var(--fs-6)',
                fontVariantNumeric: 'tabular-nums',
                color: data.confidence >= 0.7 ? 'var(--ink)' : data.confidence >= 0.4 ? 'var(--dim)' : 'var(--faint)',
              }}>
                置信度 {Math.round(data.confidence * 100)}%
              </div>
            )}

            {/* 引用来源 */}
            {data.sources?.length > 0 && (
              <div style={{ marginTop: 12, display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <span style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', marginRight: 4 }}>引用：</span>
                {data.sources.map((s, i) => (
                  <Tag key={i} color="var(--graphite)" style={{ cursor: s.id ? 'pointer' : 'default', fontSize: 'var(--fs-6)' }}
                    onClick={() => s.id && s.type === 'project' && navigate(`/projects?projectId=${s.id}`)}>
                    {s.title}
                  </Tag>
                ))}
              </div>
            )}

            {/* 建议操作按钮 */}
            {data.suggestedActions?.length > 0 && (
              <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', fontWeight: 500 }}>建议操作</span>
                {data.suggestedActions.map((action, i) => (
                  <Button key={i} size="small" type={action.confirmRequired ? 'default' : 'primary'}
                    onClick={() => handleActionExecute(action)}
                    danger={action.key === 'flag_risk'} className="ui-control">
                    {action.label}
                  </Button>
                ))}
              </div>
            )}

            {/* V7: 可操作 Action 卡片 */}
            {data.actions?.length > 0 && (
              <>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)', fontWeight: 500, marginBottom: 4, marginTop: 4 }}>建议</div>
                {data.actions
                  .filter(a => a.type === 'action')
                  .map((action, i) => (
                    <AIActionCard key={i} action={action} onExecute={handleActionExecute} />
                  ))}
                {/* 传统快捷动作（type !== 'action'） */}
                {data.actions.filter(a => a.type !== 'action').length > 0 && (
                  <AIActionList actions={data.actions.filter(a => a.type !== 'action')} onAction={handleAction} />
                )}
              </>
            )}

            {/* 原始分析（折叠展示） */}
            {data.rawAnalysis && (
              <>
                <Divider style={{ margin: '8px 0', fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>
                  <span
                    style={{ cursor: 'pointer', userSelect: 'none' }}
                    onClick={() => setRawExpanded(!rawExpanded)}
                  >
                    {rawExpanded ? <LedgerIcon name="chevronDown" style={{ fontSize: 'var(--fs-6)' }} /> : <LedgerIcon name="chevronRight" style={{ fontSize: 'var(--fs-6)' }} />}
                    {' '}AI 深度分析
                  </span>
                </Divider>
                {rawExpanded && (
                  <div style={{
                    background: 'var(--sunk)',
                    borderRadius: 0,
                    padding: '10px 12px',
                    position: 'relative',
                  }}>
                    <Button
                      type="text"
                      size="small"
                      icon={<LedgerIcon name="copy" />}
                      onClick={() => handleCopy(data.rawAnalysis)}
                      style={{ position: 'absolute', top: 4, right: 4, fontSize: 'var(--fs-6)' }}
                      className="ui-control" />
                    <AIMarkdownContent content={data.rawAnalysis} style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }} />
                  </div>
                )}
              </>
            )}

            {/* 操作结果反馈：中性表面 + 边框，去除绿色普通成功态 */}
            {actionResults.length > 0 && (
              <>
                <Divider style={{ margin: '8px 0', fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>
                  <LedgerIcon name="checkCircle" style={{ marginRight: 4 }} />已执行操作
                </Divider>
                {actionResults.slice(-3).map((ar, i) => (
                  <div key={i} style={{
                    padding: '6px 10px',
                    marginBottom: 4,
                    background: 'var(--surface1)',
                    borderRadius: 'var(--r-ctl)',
                    fontSize: 'var(--fs-5)',
                    color: 'var(--ink)',
                    border: '1px solid var(--line)',
                  }}>
                    ✓ {ar.action.label} <span style={{ color: 'var(--dim)' }}>— {ar.result.type === 'navigate' ? '已跳转' : '已执行'}</span>
                  </div>
                ))}
              </>
            )}
          </>
        )}

        {/* 自由问答模式 */}
        {activeMode === 'free_ask' && (
          <div>
            {chatHistory.length === 0 && !isStreaming && (
              <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--faint)' }}>
                <div style={{
                  width: 48, height: 48, borderRadius: 0,
                  background: 'var(--surface1)', margin: '0 auto 12px',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  <LedgerIcon name="agent" style={{ fontSize: 'var(--fs-2)', color: 'var(--graphite)' }} />
                </div>
                <div style={{ fontSize: 'var(--fs-4)', fontWeight: 500, color: 'var(--ink)', marginBottom: 4 }}>
                  基于当前页面数据回答
                </div>
                <div style={{ fontSize: 'var(--fs-5)', color: 'var(--dim)' }}>
                  问我关于项目、指标、风险等任何问题
                </div>
              </div>
            )}
            {chatHistory.map((msg, i) => (
              <div key={`${chatVersion}-${i}`} style={{
                marginBottom: 10,
                display: 'flex',
                justifyContent: msg.role === 'user' ? 'flex-end' : 'flex-start',
              }}>
                <div style={{
                  maxWidth: '85%',
                  background: msg.role === 'user' ? 'var(--accent)' : msg.isError ? 'var(--downWash)' : 'var(--surface1)',
                  color: msg.role === 'user' ? 'var(--accent-fg)' : 'var(--ink)',
                  padding: '8px 12px',
                  borderRadius: 'var(--r-ctl)',
                }}>
                  <ToolSteps steps={msg.toolSteps} />
                  {msg.role !== 'user' && <ThinkingBlock text={msg.thinking} />}
                  {msg.role === 'user' ? (
                    <span style={{ fontSize: 'var(--fs-4)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{msg.content}</span>
                  ) : (
                    <AIMarkdownContent content={msg.content} compact allowedUrls={(msg.sources || []).filter((s) => s?.type === 'web').map((s) => s.id)} />
                  )}
                  {msg.isMock && <Tag style={{ marginLeft: 4, fontSize: 'var(--fs-6)', fontWeight: 600 }}>规则分析（非AI）</Tag>}
                  <AnswerDetails msg={msg} onNavigate={path => { onClose?.(); navigate(path); }}
                    onAsk={!isStreaming && i === chatHistory.length - 1 ? handleChat : null} />
                  {msg.isError && (
                    <div role="alert">
                      {msg.error !== msg.content && msg.error}
                      {!isStreaming && i === chatHistory.length - 1 && chatHistory[i - 1]?.role === 'user' && (
                        <Button size="small" type="link" onClick={() => handleChat(chatHistory[i - 1].content)}>重试</Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {/* SSE 流式输出中的 assistant 消息 */}
            {isStreaming && (
              <div style={{
                marginBottom: 10,
                display: 'flex',
                justifyContent: 'flex-start',
              }}>
                <div style={{
                  maxWidth: '85%',
                  background: 'var(--surface1)',
                  color: 'var(--ink)',
                  padding: '8px 12px',
                  borderRadius: 'var(--r-ctl)',
                }}>
                  <ToolSteps steps={toolSteps} streaming />
                  <ThinkingBlock text={streamThinking} open={!streamContent} />
                  {streamContent ? (
                    <AIMarkdownContent content={streamContent} compact allowedUrls={streamSources} />
                  ) : (
                    <span style={{ fontSize: 'var(--fs-4)', color: 'var(--dim)' }}>AI 正在思考<span className="streaming-cursor">▍</span></span>
                  )}
                </div>
              </div>
            )}
            {/* 「AI 正在思考」只认流式状态之外的同步降级路径；流式自己有光标提示 */}
            {loading && chatHistory.length > 0 && !isStreaming && (
              <div style={{ textAlign: 'center', padding: 8, color: 'var(--dim)', fontSize: 'var(--fs-5)' }}>
                AI 正在思考...
              </div>
            )}
          </div>
        )}
      </div>

      {activeMode === 'free_ask' && !followingChat && (
        <Button size="small" className="ui-control" style={{ alignSelf: 'center' }}
          onClick={() => setFollowingChat(true)}>回到最新消息</Button>
      )}

      {/* 底部输入框（自由问答模式）：手机端补足底部安全区留白 */}
      {activeMode === 'free_ask' && (
        <div className="ai-chat-dock" style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)', background: 'var(--sunk)', flexShrink: 0 }}>
          <AIChatInput
            key={chatVersion}
            onSend={handleChat}
            onStop={abort}
            loading={isStreaming}
            suggestedFollowUps={
              chatHistory.length === 0
                ? (data?.actions?.filter(a => a.type === 'action').map(a => a.label) || ['当前有哪些风险项目？', '本周指标达成情况如何？', '下周应该优先做什么？'])
                : []
            }
          />
        </div>
      )}
    </PanelModal>
  );
}
