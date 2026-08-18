/**
 * 记录最后一次指针按下的位置。
 * ------------------------------------------------------------------
 * 用来让弹出层「从你点的那个按钮长出来」而不是凭空出现在屏幕中央。
 * 做成全局监听而不是逐个改 onClick(e)：全站十几个弹出层、几十个触发点，
 * 逐个透传事件对象既啰嗦又容易漏，而 pointerdown 一定发生在弹层打开之前。
 * 键盘触发（Enter/空格）不会产生 pointerdown，坐标保持为 null，
 * 此时弹层退回默认的居中缩放 —— 这正是键盘用户期望的行为。
 */
let last = null;

if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (e) => {
    // 只认真实指针；键盘触发的 click 事件 pointerType 为空
    if (e.clientX || e.clientY) last = { x: e.clientX, y: e.clientY, t: Date.now() };
  }, { capture: true, passive: true });
  // 键盘操作时清掉坐标，避免用上一次鼠标点的位置
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') last = null;
  }, { capture: true, passive: true });
}

/** 取最近一次指针位置；超过 1.5 秒视为过期（不是这次点击引发的） */
export function getLastPointer() {
  if (!last) return null;
  if (Date.now() - last.t > 1500) return null;
  return { x: last.x, y: last.y };
}
