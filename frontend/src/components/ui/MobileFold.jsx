import React, { useState } from 'react';
import LedgerIcon from './LedgerIcon';

/**
 * 手机上的次级区块折叠
 * ------------------------------------------------------------------
 * 主控台 3,670px、经营预测 3,932px —— 手机上要滚十几屏才能翻完。
 * 桌面完全不折叠（直接渲染 children），只有手机档（≤767px）时收成一行标题，点开展开。
 * 用 CSS 媒体查询判断而不是 JS 宽度：避免 SSR/首帧闪烁，也不用监听 resize。
 */
export default function MobileFold({ title, hint, defaultOpen = false, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`mfold ${open ? 'mfold-on' : ''}`}>
      <button type="button" className="mfold-h" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="mfold-t">{title}</span>
        {hint ? <span className="mfold-hint">{hint}</span> : null}
        <LedgerIcon name="chevronDown" className="mfold-arrow" />
      </button>
      <div className="mfold-body">{children}</div>
    </div>
  );
}
