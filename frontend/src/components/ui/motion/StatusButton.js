import React, { useRef, useState, useCallback, useEffect } from 'react';
import { Button } from 'antd';

/**
 * StatusButton — idle → loading → success/error 三态按钮（leotexiao 057 Status Pill + 066 Submit States）
 *
 * 用法：onClick 返回 Promise；resolve → success 态(对勾描线) 1.6s 后回 idle，reject → error 态后回 idle。
 * 三态间背景/文字 0.35s 交叉过渡；loading 用旋转环。卸载安全（定时器清理）。
 */
function StatusButton({ onClick, children, successText = '完成', errorText = '失败', resetDelay = 1600, icon, ...rest }) {
  const [state, setState] = useState('idle');
  const timerRef = useRef(null);
  const aliveRef = useRef(true);

  useEffect(() => () => { aliveRef.current = false; if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const run = useCallback(async (e) => {
    if (state !== 'idle' || !onClick) return;
    setState('loading');
    try {
      await onClick(e);
      if (!aliveRef.current) return;
      setState('success');
    } catch {
      if (!aliveRef.current) return;
      setState('error');
    }
    timerRef.current = setTimeout(() => { if (aliveRef.current) setState('idle'); }, resetDelay);
  }, [state, onClick, resetDelay]);

  return (
    <Button {...rest} className={`status-btn ${rest.className || ''}`} data-state={state} onClick={run} disabled={rest.disabled || state === 'loading'}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {state === 'idle' && icon}
        {state === 'loading' && <span className="status-btn-icon" />}
        {state === 'success' && (
          <svg className="status-btn-icon" viewBox="0 0 16 16" fill="none">
            <path className="status-check" d="M3 8.5L6.5 12L13 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
        <span>{state === 'success' ? successText : state === 'error' ? errorText : children}</span>
      </span>
    </Button>
  );
}

export default StatusButton;
