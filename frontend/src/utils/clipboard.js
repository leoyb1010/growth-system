/**
 * 复制到剪贴板 —— 成功失败都要说话。
 * ---------------------------------------------------------------------------
 * antd 的 `Text copyable` 成功时会把图标换成对勾，但**失败时完全静默**：
 * 非 HTTPS、无剪贴板权限、或浏览器直接拒绝时，用户点了没反应，
 * 会以为按钮坏了、反复点，最后手动去选文本 —— 而这段 Prompt 通常有几百字。
 * 所以失败要明说，并给出"请手动选中复制"的退路。
 */
export async function copyText(text, { onOk, onFail } = {}) {
  const s = String(text ?? '');
  if (!s) { onFail?.('没有可复制的内容'); return false; }
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(s);
      onOk?.();
      return true;
    }
    throw new Error('no clipboard api');
  } catch {
    // 退路：老浏览器与非安全上下文只能走 execCommand
    try {
      const ta = document.createElement('textarea');
      ta.value = s;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      if (ok) { onOk?.(); return true; }
      throw new Error('execCommand failed');
    } catch {
      onFail?.('浏览器拒绝了复制，请手动选中文本后按 ⌘C');
      return false;
    }
  }
}
