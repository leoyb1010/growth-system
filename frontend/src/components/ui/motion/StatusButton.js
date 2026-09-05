import React, { useRef, useState, useCallback, useEffect } from 'react';
import { Button } from 'antd';
import LedgerIcon from '../LedgerIcon';

/**
 * StatusButton — idle → loading → success/error 三态按钮（leotexiao 057 Status Pill + 066 Submit States）
 *
 * 用法：onClick 返回 Promise；resolve → success 态(对勾描线) 1.6s 后回 idle，reject → error 态后回 idle。
 * 三态间走 120ms 状态色过渡；loading 用旋转环。卸载安全（定时器清理）。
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
    <Button {...rest} className={[`status-btn ${rest.className||''}`, 'ui-control'].filter(Boolean).join(' ')} data-state={state} onClick={run} disabled={rest.disabled || state === 'loading'}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
        {state === 'idle' && icon}
        {state === 'loading' && <span className="status-btn-icon" />}
        {state === 'success' && (
          <span className="status-btn-icon"><LedgerIcon name="check" size={14} /></span>
        )}
        <span>{state === 'success' ? successText : state === 'error' ? errorText : children}</span>
      </span>
    </Button>
  );
}

export default StatusButton;
