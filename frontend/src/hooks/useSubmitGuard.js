import { useState, useCallback, useRef, useEffect } from 'react';

/**
 * 防重复提交 Hook
 * 在异步提交期间锁定提交按钮，防止重复点击
 *
 * @param {Function} submitFn - 异步提交函数
 * @param {Object} options
 * @param {number} options.cooldown - 提交后冷却时间(ms)，默认0
 * @returns {{ submit: Function, isSubmitting: boolean }}
 *
 * @example
 * const { submit, isSubmitting } = useSubmitGuard(async (values) => {
 *   await api.post('/api/projects', values);
 * });
 *
 * <Button loading={isSubmitting} onClick={() => submit(formValues)}>提交</Button>
 */
function useSubmitGuard(submitFn, { cooldown = 0 } = {}) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const cooldownTimer = useRef(null);
  // 真正的锁必须是 ref：state 要等下一次渲染才更新，同一 tick 内的两次点击拿到的是
  // 同一个闭包（isSubmitting 都是 false），只靠 state 守卫会双双放行 —— 恰恰是要防的场景。
  // state 只负责驱动按钮 loading 态。
  const locked = useRef(false);

  const submit = useCallback(async (...args) => {
    if (locked.current) return; // 正在提交，忽略
    locked.current = true;

    setIsSubmitting(true);
    try {
      const result = await submitFn(...args);
      return result;
    } finally {
      if (cooldown > 0) {
        // 冷却期：延迟解锁
        cooldownTimer.current = setTimeout(() => {
          locked.current = false;
          setIsSubmitting(false);
        }, cooldown);
      } else {
        locked.current = false;
        setIsSubmitting(false);
      }
    }
  }, [submitFn, cooldown]);

  useEffect(() => () => { if (cooldownTimer.current) clearTimeout(cooldownTimer.current); }, []);

  return { submit, isSubmitting };
}

export default useSubmitGuard;
