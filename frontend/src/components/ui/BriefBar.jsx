import React, { useState } from 'react';
import LedgerIcon from './LedgerIcon';
import SurfaceModal from './SurfaceModal';
import './briefBar.css';

// 预览只取首句，避免把全文变成按钮的无障碍名称。
export function briefPreview(text) {
  const first = String(text || '').trim().split(/[。！？\n]/, 1)[0];
  return first.length > 40 ? `${first.slice(0, 40)}…` : first;
}

export function BriefDialog({ title, open, onClose, focusTriggerAfterClose = true, children }) {
  return (
    <SurfaceModal className="brief-dialog" title={title} open={open} onCancel={onClose}
      focusTriggerAfterClose={focusTriggerAfterClose} width={760} centered footer={null} destroyOnHidden>
      {children}
    </SurfaceModal>
  );
}

/** 入口与快捷操作是并列按钮。需要从详情跳转或由外部操作打开时可传入受控状态。 */
export default function BriefBar({
  icon, label, summary, title = label, actions, children,
  open, onOpenChange, focusTriggerAfterClose = true, triggerRef, className = '',
}) {
  const [visible, setVisible] = useState(false);
  const shown = open ?? visible;
  const change = onOpenChange ?? setVisible;
  return (
    <div className={`brief-bar ${className}`.trim()}>
      <button ref={triggerRef} type="button" className="brief-trigger" aria-haspopup="dialog" aria-expanded={shown}
        onClick={() => change(true)}>
        <LedgerIcon name={icon} />
        <strong>{label}</strong>
        {summary && <span className="brief-summary">{summary}</span>}
        <span className="brief-hint">查看详情</span>
        <LedgerIcon name="chevronRight" />
      </button>
      {actions && <div className="brief-actions">{actions}</div>}
      <BriefDialog title={title} open={shown} onClose={() => change(false)} focusTriggerAfterClose={focusTriggerAfterClose}>
        {children}
      </BriefDialog>
    </div>
  );
}
