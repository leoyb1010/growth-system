import dayjs from 'dayjs';
import { isContinuous } from './projectManagement';

/**
 * 项目台账的时间文案（2026-10 界面改版，三个台账页共用一个出处）
 * ------------------------------------------------------------------
 * 「更新于」列、「断更」视角、「到期」列与悬停提示都从这里取，
 * 列表 / 看板 / 详情 / 今日更新各页不再各写一套。
 */

/** 断更门槛：与 /projects/stale?days=3（今日更新「待更新」）同一口径 —— 距上次更新满 3×24 小时 */
export const STALE_DAYS = 3;

const parse = (v) => {
  if (!v) return null;
  const d = dayjs(v);
  return d.isValid() ? d : null;
};

/** 距上次更新的整天数：优先用后端给的 days_since_update（与断更接口同一算法），缺了再按 updated_at 算 */
export function daysSinceUpdate(p, now = dayjs()) {
  if (!p) return null;
  if (p.days_since_update != null && Number.isFinite(Number(p.days_since_update))) return Number(p.days_since_update);
  const d = parse(p.updated_at);
  if (!d) return null;
  return Math.max(0, Math.floor(dayjs(now).diff(d, 'hour') / 24));
}

/** 断更：未完成，且距上次更新满 STALE_DAYS 天 */
export function isStale(p, now = dayjs()) {
  if (!p || p.status === '完成') return false;
  const n = daysSinceUpdate(p, now);
  return n != null && n >= STALE_DAYS;
}

/** 「更新于」文案：按日历日说「今天 / 昨天 / N 天前」；超过 60 天直接给日期 */
export function freshText(updatedAt, now = dayjs()) {
  const d = parse(updatedAt);
  if (!d) return '—';
  const days = dayjs(now).startOf('day').diff(d.startOf('day'), 'day');
  if (days <= 0) return '今天';
  if (days === 1) return '昨天';
  if (days > 60) return d.format('YY/MM/DD');
  return `${days} 天前`;
}

/** 到期列：只显示 MM/DD（跨年才带年份），剩余天数收进悬停 */
export function dueShort(dueDate, now = dayjs()) {
  const d = parse(dueDate);
  if (!d) return '—';
  return d.year() === dayjs(now).year() ? d.format('MM/DD') : d.format('YY/MM/DD');
}

/** 到期悬停：「还剩 N 天」「今天到期」「逾期 N 天」「已完成」 */
export function dueTip(p) {
  if (isContinuous(p)) { const n = actionDaysUntil(p); return p.status === '完成' ? '已结束' : n == null ? '未设动作截止日' : n < 0 ? `动作逾期 ${-n} 天` : n === 0 ? '动作今天到期' : `动作还剩 ${n} 天`; }
  if (!p || !p.due_date) return '未设到期日';
  if (p.status === '完成') return '已完成';
  const n = p.days_until_due;
  if (n == null || !Number.isFinite(Number(n))) return '';
  if (n < 0) return `逾期 ${-n} 天`;
  if (n === 0) return '今天到期';
  return `还剩 ${n} 天`;
}

/** 逾期（未完成） */
export function actionDaysUntil(p, now = dayjs()) { const d = parse(p?.action_due_date); return d ? d.startOf('day').diff(dayjs(now).startOf('day'), 'day') : null; }
export const isOverdue = (p) => !!p && p.status !== '完成' && (isContinuous(p) ? actionDaysUntil(p) != null && actionDaysUntil(p) < 0 : p.days_until_due != null && p.days_until_due < 0);

/** 时间进度（0–100 或 null） */
export function timeProgressOf(p) {
  const tp = Number(p && p.time_progress);
  return Number.isFinite(tp) ? Math.max(0, Math.min(100, tp)) : null;
}

/** 刻度只在「季度进行中且项目未完成」时画：0 / 100 处的刻度没有信息量 */
export function showTick(p) {
  const tp = timeProgressOf(p);
  return !isContinuous(p) && tp != null && tp > 0 && tp < 100 && p.status !== '完成';
}

/** 进度百分比，夹到 0–100 */
export const pctOf = (p) => Math.max(0, Math.min(100, Number(p && p.progress_pct) || 0));

// 推进记录里存的是保存那一刻的整段「本周进展」（含往日段落）。时间线只摘当天那一段：[MM/DD] 到下一个日期标记为止
export function daySegment(content, day) {
  const text = String(content || '');
  const d = dayjs(day);
  if (!d.isValid()) return text;
  const tag = `[${d.format('MM/DD')}]`;
  const at = text.indexOf(tag);
  if (at < 0) return text;
  const rest = text.slice(at + tag.length);
  const next = rest.search(/\[\d{2}\/\d{2}\]/);
  return (next >= 0 ? rest.slice(0, next) : rest).trim();
}

