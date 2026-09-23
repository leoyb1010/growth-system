import { Modal } from 'antd';

/**
 * 未保存改动的全局登记处（2026-09-23 v1.101.0）
 * ------------------------------------------------------------------
 * 此前全仓没有任何「有改动」检查：今日更新弹层写了一半进展，点到弹层外面就没了；
 * 周报就地编辑的「取消」紧挨着「保存（N 处）」，一点就清空；切页、关标签页同样静默丢失。
 *
 * 做法：谁有未保存内容，谁在这里登记一个「现在脏不脏」的函数（useUnsavedGuard）。
 *   · 弹层关闭（遮罩 / Esc / 取消）→ PanelModal 的 dirty 守卫先问一句；
 *   · 站内切页 → TransitionRoutes 在换页前查这里，有脏内容就先确认，取消则留在原页；
 *   · 关标签页 / 刷新 → beforeunload。
 * 用模块级登记而不是 Context：切页拦截发生在路由层，离具体表单隔着好几层组件。
 */
const guards = new Set();

export function registerUnsaved(check) {
  guards.add(check);
  return () => { guards.delete(check); };
}

/** 当前是否有未保存内容；有则返回那段说明文字（给确认框用），没有返回 null */
export function pendingUnsaved() {
  for (const check of guards) {
    try {
      const msg = check();
      if (msg) return typeof msg === 'string' ? msg : '有尚未保存的修改';
    } catch (e) { /* 单个守卫出错不影响其余 */ }
  }
  return null;
}

let confirming = null;

/**
 * 「放弃未保存的修改？」确认框。返回 Promise<boolean>：true = 放弃并继续，false = 留下继续编辑。
 * 同一时刻只弹一个（Esc 连按、切页与关弹层同时触发时不叠框）。
 */
export function confirmDiscard({ title = '放弃未保存的修改？', content, okText = '放弃修改', cancelText = '继续编辑' } = {}) {
  if (confirming) return confirming;
  confirming = new Promise((resolve) => {
    Modal.confirm({
      title,
      content: content || '刚才填写的内容还没有保存，离开后会丢失。',
      okText,
      cancelText,
      okButtonProps: { danger: true },
      autoFocusButton: 'cancel',
      onOk: () => resolve(true),
      onCancel: () => resolve(false),
    });
  }).finally(() => { confirming = null; });
  return confirming;
}

export const __private = { guards };
