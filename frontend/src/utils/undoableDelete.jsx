import React, { useEffect, useRef, useState } from 'react';
import { message } from 'antd';
import { notifyFetchError } from './constants';
import { announceToScreenReader } from './antdStatic';

/**
 * 可撤销的删除（2026-09-23 v1.101.0，用户拍板：删除 8 秒内可撤销，纯前端延迟提交）
 * ------------------------------------------------------------------
 * 原有的删除确认一个不减；确认之后：
 *   1. 列表里立刻拿掉这一项（onHide）—— 手感上「已经删了」；
 *   2. 顶部提示「已删除「X」 · 撤销」，底部一条 8 秒倒计时条；
 *   3. 8 秒内点撤销 → 不发任何请求，恢复这一项（onRestore）；
 *   4. 8 秒到 → 才真正调删除接口（commit）；接口失败 → 自动恢复并说明原因，不留「看着删了其实没删」。
 * 计时器挂在模块级：切到别的页面照样到点提交；窗口期内关标签页，浏览器先弹「离开此页？」
 * （此刻还没提交，真离开就等于没删 —— 失败方向是保守的：数据还在）。
 * 服务端不需要任何改动：撤销窗口里根本没有写请求。
 *
 * 2026-10（借 sonner）：鼠标停在撤销条上、或键盘焦点落在「撤销」上时暂停倒计时（倒计时条一起停），
 * 移开后按剩余时间继续。只借这一条 —— 「页面隐藏也暂停」与「切页照样到点提交」冲突，不借。
 * 提示的生命周期只认这里的计时器（antd message duration=0，到点由 finish 统一销毁），两边不会各走各的表。
 */
export const UNDO_MS = 8000;
const pending = new Map();

/** 撤销窗口里的行：任何一次重新取数都不该把它带回列表（它只是还没提交删除） */
export function withoutPending(rows, prefix) {
  if (!Array.isArray(rows) || !pending.size) return rows;
  return rows.filter((r) => !(r && pending.has(`${prefix}:${r.id}`)));
}

// 登出 / 会话失效：作废全部待提交的删除（不发请求）。失败方向是保守的 —— 数据还在；
// 绝不能在窗口期内换了账号，再用新账号的令牌把上一位的删除发出去。
function cancelAllPending() {
  for (const entry of [...pending.values()]) entry.cancel();
}
if (typeof window !== 'undefined') window.addEventListener('leobms:session-end', cancelAllPending);

function onBeforeUnload(e) {
  if (!pending.size) return undefined;
  e.preventDefault();
  e.returnValue = '';
  return '';
}
function syncUnloadGuard() {
  if (typeof window === 'undefined') return;
  window.removeEventListener('beforeunload', onBeforeUnload);
  if (pending.size) window.addEventListener('beforeunload', onBeforeUnload);
}

function UndoToast({ label, onUndo, onPause, onResume }) {
  const [paused, setPaused] = useState(false);
  // 悬停与聚焦各算一次暂停（两者都离开才继续）；记次数供卸载时归还
  const holdsRef = useRef(0);
  const pause = () => { holdsRef.current += 1; setPaused(true); if (onPause) onPause(); };
  const resume = () => { if (holdsRef.current > 0) holdsRef.current -= 1; setPaused(false); if (onResume) onResume(); };
  // 悬停时被新提示挤出（message maxCount）会直接卸载、收不到 mouseleave / blur：卸载时把没归还的暂停都还回去，
  // 否则删除永远不提交、离开页面一直被拦（2026-10-17 审计）
  const resumeRef = useRef(onResume);
  resumeRef.current = onResume;
  useEffect(() => () => {
    while (holdsRef.current > 0) { holdsRef.current -= 1; if (resumeRef.current) resumeRef.current(); }
  }, []);
  return (
    <span className={paused ? 'undo-toast undo-toast-paused' : 'undo-toast'}
      onMouseEnter={pause} onMouseLeave={resume} onFocus={pause} onBlur={resume}>
      <span className="undo-toast-label">{label}</span>
      <button type="button" className="link-btn undo-btn" onClick={onUndo}>撤销</button>
      <i className="undo-bar" aria-hidden="true" />
    </span>
  );
}

/**
 * @param {object} opts
 * @param {string} opts.key       唯一键（如 `project:12`），同一项重复删除只保留一个窗口
 * @param {string} opts.label     提示文字，如「已删除「新增支付通道」」
 * @param {Function} opts.commit  真正的删除请求（返回 Promise）
 * @param {Function} [opts.onHide]      立即从界面拿掉
 * @param {Function} [opts.onRestore]   撤销或失败时恢复
 * @param {Function} [opts.onCommitted] 提交成功后的刷新
 */
export function undoableDelete({ key, label, commit, onHide, onRestore, onCommitted }) {
  if (pending.has(key)) return;
  const toastKey = `undo:${key}`;
  let settled = false;
  const finish = () => {
    pending.delete(key);
    syncUnloadGuard();
    message.destroy(toastKey);
  };
  const undo = () => {
    if (settled) return;
    settled = true;
    clearTimeout(entry.timer);
    finish();
    if (onRestore) onRestore();
    message.info('已撤销删除');
  };
  const fire = async () => {
    if (settled) return;
    settled = true;
    finish();
    try {
      await commit();
      if (onCommitted) onCommitted();
    } catch (err) {
      if (onRestore) onRestore();
      notifyFetchError(err, '删除没有完成，已恢复原样');
    }
  };
  // 暂停 / 继续：记下剩余时间，继续时只等剩下的那段（悬停与聚焦可能交替触发，按计数合并）
  let remaining = UNDO_MS;
  let startedAt = Date.now();
  let holds = 0;
  const entry = {
    cancel: () => {
      if (settled) return;
      settled = true;
      clearTimeout(entry.timer);
      finish();
    },
    pause: () => {
      if (settled) return;
      holds += 1;
      if (holds > 1) return;
      clearTimeout(entry.timer);
      entry.timer = null;
      remaining = Math.max(0, remaining - (Date.now() - startedAt));
    },
    resume: () => {
      if (settled || holds === 0) return;
      holds -= 1;
      if (holds > 0) return;
      startedAt = Date.now();
      entry.timer = setTimeout(fire, remaining);
    },
    timer: setTimeout(fire, UNDO_MS),
  };
  pending.set(key, entry);
  syncUnloadGuard();
  if (onHide) onHide();
  message.open({
    key: toastKey,
    type: 'success',
    content: <UndoToast label={label} onUndo={undo} onPause={entry.pause} onResume={entry.resume} />,
    duration: 0,
  });
  announceToScreenReader(`${label}。8 秒内可撤销。`);
}

export const __private = { pending, cancelAllPending };
export { UndoToast as __UndoToastForTest };
