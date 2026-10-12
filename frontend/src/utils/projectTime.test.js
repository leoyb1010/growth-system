import { describe, expect, test } from 'vitest';
import dayjs from 'dayjs';
import { freshText, daysSinceUpdate, isStale, dueShort, dueTip, showTick, STALE_DAYS, daySegment } from './projectTime';
import { typeForSubmit, typeFieldsOf, quarterOfMonth, NEXT_WEEK_TYPE, PROJECT_STATUSES, PROJECT_TYPES } from './projectForm';
import { matchLens, LENSES } from '../components/ui/ProjectFilterBar';
import { colOf } from '../components/ui/ProjectKanban';

const NOW = dayjs('2026-10-12T10:00:00');

describe('更新于 / 断更', () => {
  test('按日历日说今天 / 昨天 / N 天前', () => {
    expect(freshText('2026-10-12T08:00:00', NOW)).toBe('今天');
    expect(freshText('2026-10-11T23:00:00', NOW)).toBe('昨天');
    expect(freshText('2026-10-08T09:00:00', NOW)).toBe('4 天前');
    expect(freshText(null, NOW)).toBe('—');
    expect(freshText('2026-06-01T09:00:00', NOW)).toBe('26/06/01');
  });
  test('断更 = 未完成且满 3 天（与 /projects/stale 同口径），优先用后端 days_since_update', () => {
    expect(STALE_DAYS).toBe(3);
    expect(isStale({ status: '进行中', days_since_update: 3 }, NOW)).toBe(true);
    expect(isStale({ status: '进行中', days_since_update: 2 }, NOW)).toBe(false);
    expect(isStale({ status: '完成', days_since_update: 30 }, NOW)).toBe(false);
    // 后端没给时按 updated_at 的整 24 小时算
    expect(daysSinceUpdate({ updated_at: '2026-10-09T09:00:00' }, NOW)).toBe(3);
    expect(daysSinceUpdate({ updated_at: '2026-10-09T11:00:00' }, NOW)).toBe(2);
  });
});

describe('到期', () => {
  test('MM/DD，跨年带年份；悬停说剩余 / 逾期', () => {
    expect(dueShort('2026-10-31', NOW)).toBe('10/31');
    expect(dueShort('2027-01-05', NOW)).toBe('27/01/05');
    expect(dueShort(null, NOW)).toBe('—');
    expect(dueTip({ due_date: '2026-10-31', days_until_due: 19, status: '进行中' })).toBe('还剩 19 天');
    expect(dueTip({ due_date: '2026-10-01', days_until_due: -11, status: '风险' })).toBe('逾期 11 天');
    expect(dueTip({ due_date: '2026-10-12', days_until_due: 0, status: '进行中' })).toBe('今天到期');
    expect(dueTip({ due_date: '2026-10-01', days_until_due: -11, status: '完成' })).toBe('已完成');
    expect(dueTip({})).toBe('未设到期日');
  });
  test('时间刻度只在季度进行中且未完成时画', () => {
    expect(showTick({ time_progress: 58, status: '进行中' })).toBe(true);
    expect(showTick({ time_progress: 100, status: '进行中' })).toBe(false);
    expect(showTick({ time_progress: 58, status: '完成' })).toBe(false);
    expect(showTick({ status: '进行中' })).toBe(false);
  });
});

describe('视角与看板列', () => {
  test('七个视角含断更；风险视角收「阻塞中」', () => {
    expect(LENSES.map((l) => l.key)).toEqual(['all', 'risk', 'stale', 'due', 'low', 'doing', 'done']);
    expect(matchLens({ status: '阻塞中' }, 'risk')).toBe(true);
    expect(matchLens({ status: '风险' }, 'risk')).toBe(true);
    expect(matchLens({ status: '进行中', days_since_update: 5 }, 'stale')).toBe(true);
    expect(matchLens({ status: '完成', days_since_update: 5 }, 'stale')).toBe(false);
  });
  test('看板：阻塞中落进风险列', () => {
    expect(colOf({ status: '阻塞中', progress_pct: 80 })).toBe('risk');
    expect(colOf({ status: '进行中', progress_pct: 80, days_until_due: 3 })).toBe('due');
  });
});

describe('表单', () => {
  test('「下周重点」是开关，不再是类型选项；数据层仍写 type=下周重点', () => {
    expect(PROJECT_TYPES).not.toContain(NEXT_WEEK_TYPE);
    expect(PROJECT_STATUSES).toContain('阻塞中');
    expect(typeForSubmit({ is_next_week: true, type: '渠道合作' })).toBe('下周重点');
    expect(typeForSubmit({ is_next_week: false, type: '渠道合作' })).toBe('渠道合作');
    expect(typeFieldsOf({ type: '下周重点' })).toEqual({ type: undefined, is_next_week: true });
    expect(typeFieldsOf({ type: '运营优化' })).toEqual({ type: '运营优化', is_next_week: false });
  });
  test('月份推出季度', () => {
    expect(quarterOfMonth('2026-01')).toBe('Q1');
    expect(quarterOfMonth('2026-03')).toBe('Q1');
    expect(quarterOfMonth('2026-04')).toBe('Q2');
    expect(quarterOfMonth('2026-10')).toBe('Q4');
    expect(quarterOfMonth('2026-13')).toBeUndefined();
    expect(quarterOfMonth(undefined)).toBeUndefined();
  });
});

describe('更新记录时间线', () => {
  test('只摘当天那一段；没有日期标记时原样返回', () => {
    const text = '[10/12] 法务约了周三；第三家报价\n[10/08] 两家卡在法务\n更早的说明';
    expect(daySegment(text, '2026-10-12')).toBe('法务约了周三；第三家报价');
    expect(daySegment(text, '2026-10-08')).toBe('两家卡在法务\n更早的说明');
    expect(daySegment('没有标记的进展', '2026-10-12')).toBe('没有标记的进展');
  });
});
