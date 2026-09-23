import { useEffect, useRef } from 'react';
import { registerUnsaved } from '../utils/unsavedGuard';

/**
 * 有未保存内容时登记守卫（见 utils/unsavedGuard.js）。
 *   · 站内切页：TransitionRoutes 换页前会问；
 *   · 关标签页 / 刷新：浏览器原生 beforeunload 提示。
 * dirty 为假时什么都不做；message 用作切页确认框里的说明。
 */
export default function useUnsavedGuard(dirty, message = '刚才填写的内容还没有保存，离开后会丢失。') {
  const stateRef = useRef({ dirty, message });
  stateRef.current = { dirty, message };

  useEffect(() => {
    if (!dirty) return undefined;
    const unregister = registerUnsaved(() => (stateRef.current.dirty ? stateRef.current.message : null));
    const onBeforeUnload = (e) => {
      e.preventDefault();
      // 旧浏览器需要 returnValue 才会弹原生确认；文案由浏览器决定，这里的字符串不会显示
      e.returnValue = '';
      return '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      unregister();
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [dirty]);
}
