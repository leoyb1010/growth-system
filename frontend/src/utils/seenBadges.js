/**
 * 「看过即消」角标
 * ------------------------------------------------------------------
 * 侧栏「今日更新 10」「经营预测 6」和右下角副驾驶的数字，本质是**状态计数**
 * （10 个项目超 3 天未更新、6 条预测告警），不是未读消息 —— 所以以前永远不消失，
 * 看过八百遍还挂在那儿。用户的直觉是「我看过了就别再提醒我」。
 *
 * 规则：访问对应页面（或打开副驾驶）时记下当时的数；只要这个数没变，就不再显示；
 * 数变了（新增了超期项目 / 新告警）才重新亮起。存 localStorage，按账号隔离。
 */
const KEY = 'leobms.seenBadges.v1';

function read() {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { return {}; }
}
function write(obj) {
  try { localStorage.setItem(KEY, JSON.stringify(obj)); } catch (e) { /* 隐私模式等：静默 */ }
}
const scoped = (userId, key) => `${userId || 'anon'}:${key}`;

/** 记录：这个角标当前的数我已经看过了 */
export function markSeen(userId, key, count) {
  const all = read();
  all[scoped(userId, key)] = { count: Number(count) || 0, at: Date.now() };
  write(all);
}

/** 该不该显示：数为 0 不显示；和上次看过的数一样也不显示；否则显示 */
export function shouldShow(userId, key, count) {
  const n = Number(count) || 0;
  if (n <= 0) return false;
  const rec = read()[scoped(userId, key)];
  if (!rec) return true;
  return rec.count !== n;
}
