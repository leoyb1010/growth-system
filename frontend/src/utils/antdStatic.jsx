import React, { useEffect } from 'react';
import { App as AntApp, message as staticMessage, Modal as StaticModal,
  notification as staticNotification } from 'antd';

/**
 * antd 静态 API 的主题桥接
 * ---------------------------------------------------------------------------
 * antd 5 起 `message.success()` / `Modal.confirm()` 这类静态调用拿不到 React 上下文，
 * 于是每次调用都会警告：
 *   Static function can not consume context like dynamic theme.
 * 后果不只是控制台噪音 —— 深色模式下这些弹层可能拿不到主题变量，白底黑字弹在深色界面上。
 *
 * 官方解法是全站改用 `App.useApp()` 拿实例，但本项目有 247 个 message 调用点、
 * 分布在 39 个文件里，逐个改成 hook 既动得多、又会把纯函数里的调用逼成组件。
 *
 * 这里只在根部挂一次 <AntApp>，把它给出的**带上下文的实例**接管到静态对象上。
 * 于是所有既有的 `message.xxx(...)` 调用不动一行，却走上了主题正确的实例。
 * 这是 antd 文档里认可的桥接写法（App 的 message 实例与静态方法签名一致）。
 */
/**
 * 读屏播报（2026-09-23 v1.101.0）：antd 的 message 没有任何 aria-live，读屏用户听不到「已保存」「保存失败」。
 * 这里把每条提示的文字同步写进两块隐藏的 live region：成功 / 普通提示走 polite，错误与警告走 assertive。
 */
function textOf(content) {
  if (typeof content === 'string' || typeof content === 'number') return String(content);
  if (content && typeof content === 'object' && !React.isValidElement(content)) return textOf(content.content);
  return '';
}
/** 直接播报一段文字（可撤销删除这类自定义提示内容是 React 元素，自动提取拿不到字） */
export function announceToScreenReader(text, assertive = false) { announce(text, assertive); }

function announce(content, assertive) {
  if (typeof document === 'undefined') return;
  const text = textOf(content);
  const el = document.getElementById(assertive ? 'sr-live-assertive' : 'sr-live-polite');
  if (!el || !text) return;
  // 先清空再写：同一句话连续出现两次（连续保存）也要再播一次
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 40);
}

function StaticBridge() {
  const { message, modal, notification } = AntApp.useApp();
  useEffect(() => {
    for (const k of ['success', 'error', 'warning', 'info', 'loading', 'open', 'destroy']) {
      if (!message[k]) continue;
      const bound = message[k].bind(message);
      staticMessage[k] = k === 'destroy' ? bound : (content, ...rest) => {
        announce(content, k === 'error' || k === 'warning');
        return bound(content, ...rest);
      };
    }
    for (const k of ['confirm', 'info', 'success', 'error', 'warning']) {
      if (modal[k]) StaticModal[k] = modal[k].bind(modal);
    }
    for (const k of ['success', 'error', 'warning', 'info', 'open', 'destroy']) {
      if (notification[k]) staticNotification[k] = notification[k].bind(notification);
    }
  }, [message, modal, notification]);
  return null;
}

/**
 * 包在 ConfigProvider 里面（要拿到主题），包在业务组件外面（要先于它们挂载）。
 * 提示最多同时 3 条（2026-09-23）：几个请求一起失败、连续保存时不再从顶部叠出一长串。
 */
export default function AntdStaticProvider({ children }) {
  return (
    <AntApp component={false} message={{ maxCount: 3 }} notification={{ maxCount: 3 }}>
      <StaticBridge />
      <div id="sr-live-polite" className="sr-only" role="status" aria-live="polite" aria-atomic="true" />
      <div id="sr-live-assertive" className="sr-only" role="alert" aria-live="assertive" aria-atomic="true" />
      {children}
    </AntApp>
  );
}
