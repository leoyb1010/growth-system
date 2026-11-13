import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
vi.mock('antd', () => ({
  Input: (props) => <input {...props} />,
  Select: ({ options, value, onChange, ...props }) => (
    <select
      aria-label={props['aria-label']}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}));
import HomeProjectList from './HomeProjectList';
afterEach(cleanup);
const period = { mode: 'quarter', year: 2026, quarter: 'Q4' };
const projects = [
  {
    id: 1,
    name: '交付项目甲',
    management_mode: 'delivery',
    progress_pct: 35,
    status: '进行中',
    owner_name: '负责人甲',
    due_date: '2026-12-01',
    type: '增长',
  },
  {
    id: 2,
    name: '运营项目乙',
    management_mode: 'continuous',
    progress_pct: 99,
    cycle_goal: {
      actual_value: 25,
      target_value: 100,
      unit: '单',
      metric_name: '签约客户',
    },
    operating_status: '正常运营',
    owner_name: '负责人乙',
  },
  ...Array.from({ length: 5 }, (_, i) => ({
    id: 3 + i,
    name: '交付项目' + (3 + i),
    management_mode: 'delivery',
    progress_pct: 0,
    status: '未启动',
  })),
  {
    id: 8,
    name: '末项运营',
    management_mode: 'continuous',
    progress_pct: 88,
    cycle_goal: null,
    goal_attainment_pct: null,
  },
];
test('all eight projects across both management types are rendered without preferences or truncation; keyboard reaches the end', () => {
  render(
    <HomeProjectList
      projects={projects}
      period={period}
      onOpen={vi.fn()}
      availability="ready"
    />,
  );
  expect(screen.getAllByRole('button')).toHaveLength(8);
  expect(screen.getByText('末项运营')).toBeTruthy();
  const region = screen.getByRole('region', { name: '项目列表' });
  Object.defineProperties(region, {
    scrollHeight: { value: 960, configurable: true },
    clientHeight: { value: 288, configurable: true },
  });
  fireEvent.keyDown(region, { key: 'End' });
  expect(region.scrollTop).toBe(672);
});
test('delivery and ongoing rows use their actual metrics; missing delivery progress and ongoing goal never become zero', () => {
  render(
    <HomeProjectList
      projects={[
        ...projects,
        {
          id: 9,
          name: '缺进度交付',
          management_mode: 'delivery',
          progress_pct: null,
          status: '进行中',
        },
      ]}
      period={period}
      onOpen={vi.fn()}
      availability="ready"
    />,
  );
  const delivery = screen.getByRole('button', { name: /交付项目甲/ });
  expect(delivery.textContent).toContain('35%');
  expect(delivery.textContent).toContain('负责人甲');
  expect(delivery.textContent).toContain('2026-12-01');
  const operating = screen.getByRole('button', { name: /运营项目乙/ });
  expect(operating.textContent).toContain('25 / 100 单');
  expect(operating.textContent).toContain('25%');
  expect(operating.textContent).not.toContain('99%');
  expect(
    screen.getByRole('button', { name: /末项运营/ }).textContent,
  ).toContain('尚未设置周期目标');
  expect(
    screen.getByRole('button', { name: /缺进度交付/ }).textContent,
  ).toContain('进度未录入');
});
test('type and search filters default to all and never discard the final row', () => {
  render(
    <HomeProjectList
      projects={projects}
      period={period}
      onOpen={vi.fn()}
      availability="ready"
    />,
  );
  fireEvent.change(screen.getByLabelText('项目类型'), {
    target: { value: 'continuous' },
  });
  expect(screen.getAllByRole('button')).toHaveLength(2);
  fireEvent.change(screen.getByLabelText('搜索项目'), {
    target: { value: '末项' },
  });
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(screen.getByText(/展示 1.*共 8/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('搜索项目'), {
    target: { value: '无匹配' },
  });
  expect(screen.getByText('没有匹配的项目')).toBeTruthy();
});
test('empty, loading, error and forbidden are distinct', () => {
  const { rerender } = render(
    <HomeProjectList projects={[]} period={period} availability="ready" />,
  );
  expect(screen.getByText('所选期间暂无项目')).toBeTruthy();
  rerender(
    <HomeProjectList projects={[]} period={period} availability="loading" />,
  );
  expect(screen.getByText('正在读取项目…')).toBeTruthy();
  rerender(
    <HomeProjectList projects={[]} period={period} availability="error" />,
  );
  expect(screen.getByText('项目读取失败，请重试')).toBeTruthy();
  rerender(
    <HomeProjectList projects={[]} period={period} availability="forbidden" />,
  );
  expect(screen.getByText('当前账号暂无项目查看权限')).toBeTruthy();
});

test('the displayed operating attention status is surfaced even if raw status is in progress', () => {
  render(
    <HomeProjectList
      projects={[
        {
          id: 1,
          name: '运营关注',
          management_mode: 'continuous',
          status: '进行中',
          operating_status: '需关注',
        },
      ]}
      period={period}
      availability="ready"
    />,
  );
  const row = screen.getByRole('button', { name: /运营关注/ });
  expect(row.querySelector('.mh-project-status').textContent).toContain(
    '需关注',
  );
  expect(
    row.querySelector('.mh-project-status').classList.contains('tone-downSoft'),
  ).toBe(true);
});
test('period primitives reset scrolling, while an otherwise unchanged rerender keeps position', () => {
  const { rerender } = render(
    <HomeProjectList
      projects={projects}
      period={period}
      availability="ready"
    />,
  );
  const region = screen.getByRole('region', { name: '项目列表' });
  region.scrollTop = 120;
  rerender(
    <HomeProjectList
      projects={projects}
      period={{ ...period }}
      availability="ready"
    />,
  );
  expect(region.scrollTop).toBe(120);
  rerender(
    <HomeProjectList
      projects={projects}
      period={{ ...period, quarter: 'Q1' }}
      availability="ready"
    />,
  );
  expect(region.scrollTop).toBe(0);
});
