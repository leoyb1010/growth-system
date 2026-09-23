import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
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
/**
 * 表单弹层的初始焦点（2026-09-23）：打开后光标直接落在第一个可填字段 —— 此前全站只有 1 处自动聚焦，
 * 键盘用户每次开弹层都要先 Tab 若干次。只对含表单的弹层生效；弹层自己已经安排了焦点（如今日更新把光标放进
 * 「本周进展」）就不动它。关闭后焦点回到触发按钮由 antd（rc-dialog focusTriggerAfterClose）负责。
 */
const FIRST_FIELD = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), .ant-select-selection-search-input';

export default function SurfaceModal({ rootClassName = '', onOk, confirmLoading, afterOpenChange, wrapClassName = '', ...props }) {
  const uid = `sm-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const handleAfterOpenChange = useCallback((opened) => {
    if (afterOpenChange) afterOpenChange(opened);
    if (!opened || typeof document === 'undefined') return;
    const body = document.querySelector(`.${uid} .ant-modal-body`);
    if (!body || !body.querySelector('form, .ant-form')) return;
    if (body.contains(document.activeElement)) return;
    const field = body.querySelector(FIRST_FIELD);
    if (field && typeof field.focus === 'function') {
      try { field.focus({ preventScroll: true }); } catch (e) { /* 字段已不可聚焦 */ }
    }
  }, [afterOpenChange, uid]);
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
      wrapClassName={`${wrapClassName} ${uid}`.trim()}
      afterOpenChange={handleAfterOpenChange}
      onOk={onOk ? handleOk : undefined}
      confirmLoading={confirmLoading !== undefined ? confirmLoading : autoLoading}
      {...motionProps}
      rootClassName={`${rootClassName}${refined ? ' ui-refined ui-modal' : ''}`.trim()}
    />
  );
}
