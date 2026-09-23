import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Modal } from 'antd';
import { useLocation } from 'react-router-dom';
import { isRefinedRoute } from './refinedScope';

const reducedQuery = '(prefers-reduced-motion: reduce)';
const getReduced = () => typeof window !== 'undefined' && !!window.matchMedia?.(reducedQuery).matches;
const subscribeReduced = (notify) => {
  const media = window.matchMedia?.(reducedQuery);
  if (!media) return () => {};
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
};

/**
 * 统一对话框外壳：同一个 antd Modal 实例、props、焦点与关闭规则不变，只接管呈现与提交锁。
 *
 * 提交锁（2026-09-23 v1.101.0）：onOk 返回 Promise 时，自动把「确定」按钮置为 loading 并锁住，
 * 直到它落地。此前 8 个弹层有 onOk 却没有 confirmLoading，慢网下双击就是两次写入
 * （后端「先查后插」的接口会先弹「创建成功」再弹「已存在」）。调用方显式传了 confirmLoading 时以调用方为准。
 */
export default function SurfaceModal({ rootClassName = '', onOk, confirmLoading, ...props }) {
  const { pathname } = useLocation();
  const refined = isRefinedRoute(pathname);
  const reduced = useSyncExternalStore(subscribeReduced, getReduced, () => false);
  const [autoLoading, setAutoLoading] = useState(false);
  const lockRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  const handleOk = useCallback((event) => {
    if (!onOk) return undefined;
    if (lockRef.current || confirmLoading) return undefined;
    const result = onOk(event);
    if (result && typeof result.then === 'function') {
      lockRef.current = true;
      setAutoLoading(true);
      Promise.resolve(result).catch(() => {}).finally(() => {
        lockRef.current = false;
        if (mountedRef.current) setAutoLoading(false);
      });
    }
    return result;
  }, [onOk, confirmLoading]);

  // CSS animation:none alone prevents rc-motion's end event and can leave an invisible scroll lock.
  const motionProps = refined && reduced ? { transitionName: '', maskTransitionName: '' } : {};
  return (
    <Modal
      {...props}
      onOk={onOk ? handleOk : undefined}
      confirmLoading={confirmLoading !== undefined ? confirmLoading : autoLoading}
      {...motionProps}
      rootClassName={`${rootClassName}${refined ? ' ui-refined ui-modal' : ''}`.trim()}
    />
  );
}
