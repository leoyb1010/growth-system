import { expect, test } from 'vitest';
import { isContinuous, goalPctOf, goalPeriodOf, projectMetricText, operatingStatusOf } from './projectManagement';
import { matchLens } from '../components/ui/ProjectFilterBar';
import { colOf } from '../components/ui/ProjectKanban';

const ops = { management_mode: 'continuous', progress_pct: 5, time_progress: 80, operating_status: '正常运营', status: '进行中', cycle_goal: { year: 2026, quarter: 'Q4', metric_name: '有效渠道', target_value: 20, actual_value: 12, unit: '家' } };
test('运营目标独立于旧进度；超过目标的真实达成率保留', () => {
  expect(goalPctOf(ops)).toBe(60);
  expect(projectMetricText(ops)).toBe('12 / 20 家');
  expect(goalPctOf({ ...ops, cycle_goal: { ...ops.cycle_goal, actual_value: 30 } })).toBe(150);
  expect(goalPctOf({ ...ops, cycle_goal: null })).toBeNull();
});
test('无目标的跨季项目不因旧进度自动正常或低进度预警', () => {
  const next = { ...ops, operating_status: undefined, cycle_goal: null, goal_period: { year: 2027, quarter: 'Q1' } };
  expect(goalPeriodOf(next)).toEqual({ year: 2027, quarter: 'Q1' });
  expect(operatingStatusOf(next)).toBe('待评估');
  expect(matchLens(next, 'low')).toBe(false);
  expect(colOf(next)).toBe('doing');
});
test('运营风险按衍生运营状态筛选，而非百分比阈值', () => {
  expect(matchLens(ops, 'risk')).toBe(false);
  expect(matchLens({ ...ops, operating_status: '需关注', progress_pct: 100 }, 'risk')).toBe(true);
  expect(colOf({ ...ops, operating_status: '阻塞中' })).toBe('risk');
});
test('旧fixture无模式时兼容交付项目', () => {
  expect(isContinuous({ progress_pct: 50 })).toBe(false);
  expect(goalPctOf({ progress_pct: 50 })).toBe(50);
});
