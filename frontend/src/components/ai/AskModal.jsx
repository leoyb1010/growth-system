import React, { useEffect, useRef, useState, useMemo } from 'react';
import { Button, Input } from 'antd';
import PanelModal from '../ui/PanelModal';
import AIMarkdownContent from './AIMarkdownContent';
import useAIStream from '../../hooks/useAIStream';
import useAIContext from '../../hooks/useAIContext';

/**
 * 「问一下」居中弹层（D7）。按需加载，见 AskButton。
 * 问题框预填「关于【卡片上下文】：」，光标落在末尾；⌘↵ / Ctrl↵ 发送。
 * 只做一问一答：要多轮对话、简报、周会准备，去 ⌘K →「问 AI」打开完整副驾驶。
 */
export const askPrefix = (context) => `关于【${context}】：`;

export default function AskModal({ open, onClose, context, currentObject }) {
  const { currentPage, currentObject: routeObject } = useAIContext();
  const prefix = askPrefix(context);
  const [q, setQ] = useState(prefix);
  const [asked, setAsked] = useState('');
  const [failure, setFailure] = useState(null);
  const [conversationId, setConversationId] = useState(null);
  const { streamChat, content, isStreaming, meta: streamMeta, sources: streamSources, abort } = useAIStream();
  const allowedUrls = React.useMemo(() => (streamSources || []).filter((s) => s?.type === 'web').map((s) => s.id), [streamSources]);
  const inputRef = useRef(null);

  // 关闭即中止在途的流：别让看不见的回答继续吃配额
  useEffect(() => { if (!open && isStreaming) abort?.(); }, [open, isStreaming, abort]);

  const ready = q.trim().length > prefix.trim().length;
  const submit = async () => {
    const query = q.trim();
    if (!ready || isStreaming) return;
    setAsked(query);
    setFailure(null);
    const mergedObject = (routeObject || currentObject)
      ? { ...(routeObject || {}), ...(currentObject || {}) }
      : null;
    const r = mergedObject && Object.keys(mergedObject).length > 0
      ? await streamChat(query, currentPage, mergedObject)
      : await streamChat(query, currentPage);
    if (r && r.conversationId) setConversationId(r.conversationId);
    if (r && r.error && !r.aborted) setFailure(r.error);
  };

  const focusEnd = (e) => {
    const el = e.target;
    const n = el.value.length;
    try { el.setSelectionRange(n, n); } catch (err) { /* 不可选中 */ }
  };

  return (
    <PanelModal
      open={open}
      onClose={onClose}
      title="问一下"
      subtitle={context}
      width={560}
      className="ask-modal"
      footer={(
        <div className="pm-foot">
          <span className="pm-foot-note">回答由 AI 生成，数字以页面为准{streamMeta?.isMock ? " · 规则降级" : streamMeta?.model ? ` · 模型 ${streamMeta.model}${streamMeta.isFallback ? "（兜底）" : ""}` : ""}</span>
          <Button type="primary" onClick={submit} disabled={!ready} loading={isStreaming}>发送</Button>
        </div>
      )}
    >
      <form className="ask-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Input.TextArea
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={focusEnd}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }}
          autoSize={{ minRows: 2, maxRows: 6 }}
          maxLength={500}
          aria-label="你的问题"
        />
      </form>
      {asked && (
        <div className="ask-answer" aria-live="polite" aria-busy={isStreaming}>
          {content
            ? <AIMarkdownContent content={content} allowedUrls={allowedUrls} />
            : isStreaming ? <div className="ask-wait">正在分析…</div> : null}
          {content && !isStreaming && (
            <Button type="link" onClick={() => {
              if (conversationId) window.__aiAssistant?.continueChat?.(asked, content, conversationId);
              else window.__aiAssistant?.continueChat?.(asked, content);
              onClose();
            }}>在副驾驶继续追问</Button>
          )}
          {failure && (
            <div className="ask-err" role="alert">
              <span>{failure}</span>
              <button type="button" className="link-btn" onClick={submit}>重试</button>
            </div>
          )}
        </div>
      )}
    </PanelModal>
  );
}
