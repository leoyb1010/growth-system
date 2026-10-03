import dayjs from 'dayjs';

// Both create entry points restore the same account-owned draft. Persistence is
// best effort: a full/unavailable browser store must never turn a saved API result
// into a failed save or silently discard a draft.
export function restoreProjectDraft(form, key) {
  try {
    const saved = localStorage.getItem(key);
    if (!saved) return false;
    const draft = JSON.parse(saved);
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return false;
    const date = value => value && dayjs(value).isValid() ? dayjs(value) : undefined;
    form.setFieldsValue({ ...draft, due_date: date(draft.due_date), action_due_date: date(draft.action_due_date) });
    return true;
  } catch { return false; }
}
export function saveProjectDraft(key, values) {
  try {
    const draft = { ...values };
    for (const field of ['due_date', 'action_due_date']) if (dayjs.isDayjs(draft[field])) draft[field] = draft[field].format('YYYY-MM-DD');
    localStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch { return false; }
}

export function projectDraftClosePrompt(saved) {
  return saved ? {
    title: '确认关闭？',
    content: '当前填写内容已保存为草稿，下次新增时自动恢复',
    okText: '关闭',
    cancelText: '继续填写',
  } : {
    title: '浏览器无法保存草稿',
    content: '继续填写可保留当前内容；放弃并关闭会丢失这份草稿。请先复制需要保留的内容。',
    okText: '放弃草稿并关闭',
    cancelText: '继续填写',
    okButtonProps: { danger: true },
  };
}
