import SurfaceModal from './SurfaceModal';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { getLastPointer } from '../../utils/lastPointer';
import { confirmDiscard } from '../../utils/unsavedGuard';
import useUnsavedGuard from '../../hooks/useUnsavedGuard';

/**
 * 带「未保存改动」守卫的关闭（2026-09-23 v1.101.0）。
 * dirty 为真时先问一句「放弃未保存的修改？」，确认后才真正关闭；干净时直接关。
 * 弹层自己的遮罩 / Esc / 右上角 × 走它，调用方自己的「取消」按钮也应当走它。
 */
export function useGuardedClose(dirty, onClose) {
  return useCallback(async () => {
    if (dirty && !(await confirmDiscard())) return;
    if (onClose) onClose();
  }, [dirty, onClose]);
}

/**
 * 统一弹出层
 * ------------------------------------------------------------------
 * 2026-08-18 用户批注：「所有在一侧吊起窗口的 都改为在按钮处吊起窗口，
 * 窗口不要有这么多留白，吊起的窗口自适应内容大小，不要从一侧了。」
 *
 * 旧做法是 antd Drawer：从屏幕右缘整条滑进来，高度永远是满屏 ——
 * 一个四五个字段的表单，下面能空掉大半屏。而且它出现的位置和你点的按钮
 * 隔了半个屏幕，视线要跳。
 *
 * 现在：
 *   · 居中 Modal，高度随内容（超高才滚动，最多 78vh）；
 *   · transform-origin 落在你刚点的那个按钮上，弹层从那儿放大出来，
 *     视线不用跳（坐标由 utils/lastPointer 全局记录，调用方不用改 onClick）；
 *   · 键盘触发时没有指针坐标，退回居中缩放 —— 键盘用户本来就该看中间。
 *
 * 仍然该用 Drawer 的场景：通知中枢、AI 助手这类常驻侧栏（它们本来就是"边栏"
 * 而不是"对话框"），不在本次改造范围内。
 */
export default function PanelModal({
  open, onClose, title, subtitle, footer, extra, note, width = 560, children,
  destroyOnClose = true, className = '', dirty = false, ...rest
}) {
  // 有未保存内容时：点遮罩不关、Esc/× 先确认；切页与关标签页也会被拦（useUnsavedGuard）
  const guardedClose = useGuardedClose(dirty, onClose);
  useUnsavedGuard(!!(open && dirty));
  // Drawer 的 extra（右上角操作按钮）在 Modal 上没有对应位；统一落到页脚右侧，
  // 这也更符合对话框的读法：先看内容，再决定动作。
  const resolvedFooter = footer !== undefined ? footer
    : (extra || note ? (
      <div className="pm-foot">
        {note ? <div className="pm-foot-note">{note}</div> : <span className="pm-foot-note" />}
        {extra}
      </div>
    ) : null);
  const ref = useRef(null);
  const [origin, setOrigin] = useState(null);

  useLayoutEffect(() => {
    if (!open) { setOrigin(null); return; }
    const pt = getLastPointer();
    if (!pt) return;
    // 等 Modal 真正挂到 DOM 上再量它的位置，把点击点换算成相对弹层左上角的偏移
    const id = requestAnimationFrame(() => {
      const el = ref.current?.closest('.ant-modal');
      if (!el) return;
      const r = el.getBoundingClientRect();
      setOrigin(`${Math.round(pt.x - r.left)}px ${Math.round(pt.y - r.top)}px`);
    });
    return () => cancelAnimationFrame(id);
  }, [open]);

  return (
    <SurfaceModal
      open={open}
      onCancel={guardedClose}
      footer={resolvedFooter}
      width={width}
      centered
      destroyOnHidden={destroyOnClose}
      maskClosable={!dirty}
      className={`panel-modal ${className}`.trim()}
      styles={{ content: origin ? { transformOrigin: origin } : undefined }}
      title={title ? (
        <div className="pm-head">
          <div className="pm-title">{title}</div>
          {subtitle ? <div className="pm-sub">{subtitle}</div> : null}
        </div>
      ) : null}
      {...rest}
    >
      <div className="pm-body" ref={ref}>{children}</div>
    </SurfaceModal>
  );
}
