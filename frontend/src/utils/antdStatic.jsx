import { useEffect } from 'react';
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
function StaticBridge() {
  const { message, modal, notification } = AntApp.useApp();
  useEffect(() => {
    for (const k of ['success', 'error', 'warning', 'info', 'loading', 'open', 'destroy']) {
      if (message[k]) staticMessage[k] = message[k].bind(message);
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

/** 包在 ConfigProvider 里面（要拿到主题），包在业务组件外面（要先于它们挂载）。 */
export default function AntdStaticProvider({ children }) {
  return (
    <AntApp component={false}>
      <StaticBridge />
      {children}
    </AntApp>
  );
}
