import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Form, Modal } from 'antd';
import { useLocation } from 'react-router-dom';
import { isRefinedRoute } from './refinedScope';
import useUnsavedGuard from '../../hooks/useUnsavedGuard';
import { confirmDiscard } from '../../utils/unsavedGuard';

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
/**
 * 未保存保护（2026-10-17 H4）：41 个表单弹层此前只有 2 个传了 dirty，写了一半点遮罩 / Esc / × 就静默丢掉。
 * 现在外壳统一接管，调用点不用改：
 *   · 自动：用 Form.Provider 听弹层内 antd Form 的字段变化，只要「本次打开以来」有字段被用户改过（touched）就算脏。
 *     只认本次打开以来的事件，不直接读 form.isFieldsTouched() —— forceRender / 不销毁的表单 touched 会跨次残留，
 *     那样保存成功再打开、什么都没改也会被拦。
 *   · 显式：调用方传 dirty（布尔）时以调用方为准；自己管守卫的弹层（项目页存草稿）传 dirty={false} 退出。
 *   · 脏时：遮罩不关；Esc / × / 默认「取消」先问「放弃未保存的修改？」；切页与关标签页由 useUnsavedGuard 拦。
 *   · 干净时零打扰；提交成功后调用方把 open 置 false，守卫随之撤销，下次打开重新计。
 * 嵌套弹层：内层表单的事件会沿 Provider 链冒到外层，用 WeakSet 标记「已被内层认领」，外层不重复计脏。
 */
const claimedChanges = typeof WeakSet !== 'undefined' ? new WeakSet() : null;

const FIRST_FIELD = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly]), .ant-select-selection-search-input';

export default function SurfaceModal({
  rootClassName = '', onOk, onCancel, confirmLoading, afterOpenChange, wrapClassName = '',
  dirty: dirtyProp, maskClosable, open, children, ...props
}) {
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

  // ---- 未保存保护 ----
  const [touchedSinceOpen, setTouchedSinceOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => { if (!open) setTouchedSinceOpen(false); }, [open]);
  const handleFormChange = useCallback((_name, info) => {
    const changed = info && info.changedFields;
    if (!Array.isArray(changed)) return;
    if (claimedChanges) {
      if (claimedChanges.has(changed)) return;
      claimedChanges.add(changed);
    }
    if (openRef.current && changed.some((f) => f && f.touched)) setTouchedSinceOpen(true);
  }, []);
  const dirty = dirtyProp !== undefined ? !!dirtyProp : touchedSinceOpen;
  const guardActive = !!(open && dirty);
  useUnsavedGuard(guardActive);
  const guardRef = useRef(guardActive);
  guardRef.current = guardActive;
  const askingRef = useRef(false);
  const handleCancel = useCallback(async (event) => {
    if (guardRef.current) {
      if (askingRef.current) return;
      askingRef.current = true;
      let leave = false;
      try { leave = await confirmDiscard(); } finally { askingRef.current = false; }
      if (!leave) return;
    }
    if (onCancel) onCancel(event);
  }, [onCancel]);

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
      open={open}
      onCancel={handleCancel}
      maskClosable={guardActive ? false : (maskClosable ?? true)}
      wrapClassName={`${wrapClassName} ${uid}`.trim()}
      afterOpenChange={handleAfterOpenChange}
      onOk={onOk ? handleOk : undefined}
      confirmLoading={confirmLoading !== undefined ? confirmLoading : autoLoading}
      {...motionProps}
      rootClassName={`${rootClassName}${refined ? ' ui-refined ui-modal' : ''}`.trim()}
    >
      <Form.Provider onFormChange={handleFormChange}>{children}</Form.Provider>
    </Modal>
  );
}
