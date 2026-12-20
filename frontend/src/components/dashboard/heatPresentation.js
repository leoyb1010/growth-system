import dayjs from 'dayjs';
import { paceTokenName } from '../../theme/tokens';
import { finite } from './homeData';

export function kpiPresentation(value, target, timeProgress, rate) {
  const completion =
    finite(value) !== null && finite(target) > 0
      ? (finite(rate) ?? (Number(value) / Number(target)) * 100)
      : null;
  const elapsed = finite(timeProgress);
  const gap =
    completion !== null && elapsed !== null ? completion - elapsed : null;
  const tone =
    completion === null
      ? 'mute'
      : completion >= 100
        ? 'up'
        : elapsed === null
          ? 'mute'
          : paceTokenName(completion, elapsed);
  return {
    completion,
    elapsed,
    gap,
    tone,
    achieved: completion !== null && completion >= 100,
  };
}
export function projectPresentationTone(status, rate) {
  if (['风险', '阻塞中', '阻塞'].includes(status)) return 'down';
  if (['需关注', '关注'].includes(status)) return 'downSoft';
  if (
    ['完成', '已结束', '正常运营', '达标'].includes(status) ||
    finite(rate) >= 100
  )
    return 'up';
  return 'neutral';
}
const _sortedPositivesCache = new WeakMap();
export function amountPresentation(value, positiveValues) {
  if (finite(value) === null || Number(value) === 0)
    return { tone: 'neutral', tier: 0 };
  if (Number(value) < 0) return { tone: 'down', tier: 0 };
  let sorted = Array.isArray(positiveValues) ? _sortedPositivesCache.get(positiveValues) : null;
  if (!sorted) {
    sorted = positiveValues.filter((item) => item > 0).sort((a, b) => a - b);
    if (Array.isArray(positiveValues)) _sortedPositivesCache.set(positiveValues, sorted);
  }
  const rank =
    ((sorted.indexOf(value) + sorted.lastIndexOf(value)) / 2 + 0.5) /
    sorted.length;
  return { tone: 'up', tier: Math.max(1, Math.min(5, Math.ceil(rank * 5))) };
}
export function dayReceiptChange(day, previous) {
  const unavailable = (reason) => ({
    comparable: false,
    tone: 'neutral',
    tier: 0,
    pct: null,
    reason,
  });
  if (day.state === 'future') return unavailable('未来日期，环比不可比');
  if (day.state === 'missing') return unavailable('本日未录入，环比不可比');
  if (day.state === 'masked' || finite(day.value) === null)
    return unavailable('本日金额未授权，环比不可比');
  const expected = dayjs(day.date).subtract(1, 'day').format('YYYY-MM-DD');
  if (
    !previous ||
    previous.date !== expected ||
    ['missing', 'future'].includes(previous.state)
  )
    return unavailable('未取得前一自然日数据，环比不可比');
  if (previous.state === 'masked' || finite(previous.value) === null)
    return unavailable('前一自然日金额未授权，环比不可比');
  if (previous.value <= 0) return unavailable('前一自然日非正值，环比不可比');
  const pct = ((day.value - previous.value) / previous.value) * 100;
  const magnitude = Math.abs(pct);
  return {
    comparable: true,
    pct,
    tone: magnitude < 0.5 ? 'neutral' : pct > 0 ? 'up' : 'down',
    tier:
      magnitude < 0.5
        ? 0
        : magnitude < 3
          ? 1
          : magnitude < 10
            ? 2
            : magnitude < 25
              ? 3
              : magnitude < 50
                ? 4
                : 5,
    reason: magnitude < 0.5 ? '持平（绝对变动不足0.5%）' : null,
  };
}
