import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import dayjs from 'dayjs';
import ProjectList from './ProjectList';

/**
 * 重点工作列表（2026-10 改版）
 *  · 行不再是 role=button 套按钮：项目名是独立按钮（键盘原生可达），「更新」是并列按钮
 *  · 点行空白处仍打开详情；点「更新」只触发更新
 *  · 断更（≥3 天）的行常驻「更新」，「更新于」列标断更
 *  · 到期只显示 MM/DD，剩余天数放悬停
 */
afterEach(cleanup);
const fresh = dayjs().subtract(1, 'day').toISOString();
const project = { id: 1, name: '合成键盘项目', status: '进行中', progress_pct: 30, owner_name: '合成负责人', days_until_due: 7, due_date: dayjs().add(7, 'day').format('YYYY-MM-DD'), updated_at: fresh, days_since_update: 1 };

test('carried projects show the origin without creating a second row', () => {
  render(<ProjectList items={[{ ...project, carried_over: true, year: 2026, quarter: 'Q3' }]} />);
  expect(screen.getByText('承接自 2026 Q3')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: /合成键盘项目/ })).toHaveLength(1);
});

test('no nested interactive elements: rows are not buttons, and no button contains another', () => {
  const { container } = render(<ProjectList items={[project]} onSelect={vi.fn()} onToday={vi.fn()} />);
  expect(container.querySelector('.dl-row').getAttribute('role')).toBeNull();
  container.querySelectorAll('button').forEach((b) => expect(b.querySelector('button')).toBeNull());
  expect(container.textContent).not.toMatch(/^#/);
});

test('the project name is a real button that opens the detail; clicking blank row space also opens it', () => {
  const select = vi.fn();
  const { container } = render(<ProjectList items={[project]} onSelect={select} />);
  fireEvent.click(screen.getByRole('button', { name: '合成键盘项目' }));
  fireEvent.click(container.querySelector('.dl-pct'));
  expect(select).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenLastCalledWith(project);
});

test('the row update button only triggers the update, never the detail', () => {
  const select = vi.fn(); const today = vi.fn();
  render(<ProjectList items={[project]} onSelect={select} onToday={today} />);
  const button = screen.getByRole('button', { name: '更新「合成键盘项目」' });
  fireEvent.keyDown(button, { key: 'Enter' }); fireEvent.click(button);
  expect(select).not.toHaveBeenCalled();
  expect(today).toHaveBeenCalledExactlyOnceWith(project);
});

test('stale rows (≥3 days) are marked and keep the update button visible; fresh rows say 昨天', () => {
  const stale = { ...project, id: 2, name: '断更项目', updated_at: dayjs().subtract(4, 'day').toISOString(), days_since_update: 4 };
  const { container } = render(<ProjectList items={[project, stale]} onToday={vi.fn()} />);
  const rows = container.querySelectorAll('.dl-row');
  expect(rows[0].className).not.toMatch(/dl-row-stale/);
  expect(rows[0].querySelector('.dl-fresh').textContent).toMatch(/^昨天/);
  expect(rows[1].className).toMatch(/dl-row-stale/);
  expect(rows[1].querySelector('.dl-fresh').className).toMatch(/dl-fresh-stale/);
  expect(rows[1].querySelector('.dl-fresh').textContent).toMatch(/4 天前/);
});

test('due column shows MM/DD, completed rows have no update button', () => {
  const done = { ...project, id: 3, name: '完成项目', status: '完成', progress_pct: 100 };
  const { container } = render(<ProjectList items={[project, done]} onToday={vi.fn()} />);
  expect(container.querySelector('.dl-due2').textContent).toBe(dayjs(project.due_date).format('MM/DD'));
  expect(screen.queryByRole('button', { name: '更新「完成项目」' })).toBeNull();
});

test('持续运营展示真实目标与下一步，不把历史进度与季度时间画成当前完成率', () => {
  const ops = { ...project, management_mode: 'continuous', progress_pct: 91, time_progress: 91, operating_status: '需关注', operating_status_reason: '检查点计划10家，实际8家', next_action: '完成两家渠道试运行', action_due_date: '2027-01-20', cycle_goal: { metric_name: '有效渠道', target_value: 20, actual_value: 8, unit: '家' }, goal_attainment_pct: 40 };
  const { container } = render(<ProjectList items={[ops]} onToday={vi.fn()} />);
  expect(container.textContent).toContain('8 / 20 家');
  expect(container.textContent).toContain('有效渠道');
  expect(container.textContent).toContain('40%');
  expect(container.textContent).not.toContain('91%');
  expect(container.textContent).toContain('需关注');
  expect(container.textContent).toContain('完成两家渠道试运行');
  expect(container.querySelector('.dl-bar u')).toBeNull();
});

test('跨季无目标时明确待评估，保留更新入口', () => {
  const { container } = render(<ProjectList items={[{ ...project, management_mode: 'continuous', operating_status: '待评估', cycle_goal: null }]} onToday={vi.fn()} />);
  expect(container.textContent).toContain('尚未设置周期目标');
  expect(container.textContent).not.toContain('30%');
  expect(screen.getByRole('button', { name: '更新「合成键盘项目」' })).toBeTruthy();
});
