import React from 'react';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import ReminderFootnote from './ReminderFootnote';
import { canSeeMenu } from '../../permissions/ability';

describe('周报脚注 · 提醒效果（2026-10）', () => {
  it('部门视角 / 旧周报没有该字段时不渲染', () => {
    const { container } = render(<ReminderFootnote data={undefined} />);
    expect(container.firstChild).toBeNull();
    const empty = render(<ReminderFootnote data={{ rows: [] }} />);
    expect(empty.container.firstChild).toBeNull();
  });

  it('每类提醒只显示已读率，送达为 0 时显示「—」而不是 0%', () => {
    const data = { rows: [
      { type: 'work_reminder', label: '工作日报', sent: 20, read_rate: 80, feedback_rate: 5, adoption_rate: 5 },
      { type: 'forecast_alert', label: '预测告警', sent: 0, read_rate: null, feedback_rate: null, adoption_rate: null },
    ] };
    const { container } = render(<ReminderFootnote data={data} />);
    expect(container.textContent).toContain('工作日报 80%');
    expect(container.textContent).toContain('预测告警 —');
    expect(container.textContent).not.toContain('预测告警 0%');
  });
});

describe('闭环页入口：只给管理员与部门经理', () => {
  it('管理员、部门经理可见；员工、督导、渠道账号不可见', () => {
    expect(canSeeMenu('admin', '/insights')).toBe(true);
    expect(canSeeMenu('dept_manager', '/insights')).toBe(true);
    expect(canSeeMenu('dept_staff', '/insights')).toBe(false);
    expect(canSeeMenu('supervisor', '/insights')).toBe(false);
    expect(canSeeMenu('cps_channel_user', '/insights', 'channel_user')).toBe(false);
    // CPS 叠加权限不应把员工抬进管理视角
    expect(canSeeMenu('dept_staff', '/insights', 'admin')).toBe(false);
  });
});
