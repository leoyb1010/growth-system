import { message } from 'antd';

/**
 * 乐观锁冲突（409）统一收口（2026-09-23 v1.101.0 抽出：KPI / 月度 / 成果 / 项目四页原先各写一遍）
 * ------------------------------------------------------------------
 * 别人先改了这一条：取回最新 updated_at 写回编辑态 —— 否则弹窗里的版本号停在旧值，重试永远 409，
 * 用户只能关掉重开、内容全丢（审计 L-2 / r7 M-22）。表单内容保留，提示用户核对后重存。
 * 取最新版本失败就静默：提示照样给，用户手动刷新即可。
 *
 * @returns {Promise<boolean>} true = 已按冲突处理，调用方直接 return；false = 不是冲突，照常报错
 */
export async function recoverFromConflict(err, { editingRecord, setEditingRecord, refetch, notice }) {
  if (!err || err.__status !== 409 || !editingRecord) return false;
  try {
    const res = await refetch();
    const fresh = (res?.data || []).find((r) => r.id === editingRecord.id);
    if (fresh) setEditingRecord((prev) => ({ ...prev, updated_at: fresh.updated_at }));
  } catch (refetchErr) { /* 取不到就让用户手动刷新 */ }
  message.error(notice);
  return true;
}
