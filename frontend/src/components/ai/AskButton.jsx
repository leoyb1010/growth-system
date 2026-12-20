import React, { lazy, Suspense, useEffect, useState } from 'react';
import { message } from 'antd';
import { useAuth } from '../../hooks/useAuth';
import { canUser } from '../../permissions/ability';

/**
 * 卡片原位「问一下」（D7，2026-10）
 * ------------------------------------------------------------------
 * 副驾驶常驻入口降级后，AI 从「一个没人点的顶栏胶囊」改为「挂在具体数字旁边」：
 * 点它打开居中弹层，问题框里预填这张卡的上下文（「关于【本季 GMV 完成率 20.4%】：」），
 * 只需补半句话。回答走与副驾驶同一条流式接口（/ai/chat-stream）。
 *
 * 体积：本文件只有一个按钮；弹层连同 Markdown 渲染按需加载（hover / focus 时预取），
 * 不进任何页面的首屏依赖。没有 ai.use 权限的账号不渲染按钮。
 */
const loadAskModal = () => import('./AskModal');
// 分包没取到（断网 / 刚发版）：给一句话，不让错误边界吞掉整张卡
function AskUnavailable({ open, onClose }) {
  useEffect(() => {
    if (!open) return;
    message.error('AI 问答没能加载，刷新页面后再试');
    onClose();
  }, [open, onClose]);
  return null;
}
const AskModal = lazy(() => loadAskModal().catch(() => ({ default: AskUnavailable })));
const prefetch = () => { loadAskModal().catch(() => {}); };

export default function AskButton({ context, currentObject, className = '', label = '问一下' }) {
  const auth = useAuth();
  const user = auth && auth.user;
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  if (!context || !canUser(user, 'ai.use')) return null;
  return (
    <>
      <button
        type="button"
        className={`ask-btn ${className}`.trim()}
        aria-label={`就「${context}」问 AI`}
        title="就这张卡问 AI"
        onMouseEnter={prefetch}
        onFocus={prefetch}
        onClick={(e) => { e.stopPropagation(); setMounted(true); setOpen(true); }}
      >
        {label}
      </button>
      {mounted && (
        <Suspense fallback={null}>
          {/* key=context：切换季度 / 部门后卡片数字变了，弹层整体重建，问题框预填新数字、旧回答清掉（2026-10-17 审计） */}
          <AskModal key={context} open={open} onClose={() => setOpen(false)} context={context} currentObject={currentObject} />
        </Suspense>
      )}
    </>
  );
}
