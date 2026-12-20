import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import HomeHeatmap from './HomeHeatmap';
afterEach(cleanup);
for (const [year, quarter, count, start, end] of [
  [2026, 'Q4', 92, '2026-10-01', '2026-12-31'],
  [2026, 'Q1', 90, '2026-01-01', '2026-03-31'],
  [2028, 'Q1', 91, '2028-01-01', '2028-03-31'],
]) {
  test(`${year}${quarter} renders exactly ${count} unique real dates in three weekday-aligned month calendars`, () => {
    render(
      <HomeHeatmap
        period={{ mode: 'quarter', year, quarter }}
        rows={[]}
        cutoff="2026-11-12"
        onPeriodChange={vi.fn()}
      />,
    );
    const dates = [...document.querySelectorAll('button[data-date]')].map(
      (e) => e.dataset.date,
    );
    expect(dates).toHaveLength(count);
    expect(new Set(dates).size).toBe(count);
    expect(dates[0]).toBe(start);
    expect(dates.at(-1)).toBe(end);
    expect(document.querySelectorAll('.mh-quarter-month')).toHaveLength(3);
    for (const month of document.querySelectorAll('.mh-month-days')) {
      const children = [...month.children],
        first = children.findIndex((e) => e.dataset.date);
      const d = children[first].dataset.date;
      expect(first).toBe((new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7);
      expect(
        children
          .filter((e) => !e.dataset.date)
          .every((e) => e.tagName === 'SPAN'),
      ).toBe(true);
    }
  });
}
test('2028 year has all 366 dates including leap day and month drilldown', () => {
  const onPeriodChange = vi.fn();
  render(
    <HomeHeatmap
      period={{ mode: 'year', year: 2028, quarter: 'Q1' }}
      rows={[]}
      cutoff="2028-03-01"
      onPeriodChange={onPeriodChange}
    />,
  );
  expect(document.querySelectorAll('button[data-date]')).toHaveLength(366);
  expect(document.querySelector('[data-date="2028-02-29"]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '查看2月所在季度' }));
  expect(onPeriodChange).toHaveBeenCalledWith({
    mode: 'quarter',
    quarter: 'Q1',
  });
});
test('month cells preserve zero, missing, future and masked semantics without synthesizing records', () => {
  render(
    <HomeHeatmap
      period={{ mode: 'quarter', year: 2026, quarter: 'Q4' }}
      rows={[
        { date: '2026-10-01', amount: 0, count: 0 },
        { date: '2026-10-02', count: 4 },
      ]}
      cutoff="2026-11-12"
      onPeriodChange={vi.fn()}
    />,
  );
  expect(
    document
      .querySelector('[data-date="2026-10-01"]')
      .classList.contains('zero'),
  ).toBe(true);
  expect(
    document
      .querySelector('[data-date="2026-10-02"]')
      .classList.contains('masked'),
  ).toBe(true);
  expect(
    document
      .querySelector('[data-date="2026-10-03"]')
      .classList.contains('missing'),
  ).toBe(true);
  expect(
    document
      .querySelector('[data-date="2026-11-13"]')
      .classList.contains('future'),
  ).toBe(true);
  fireEvent.click(document.querySelector('[data-date="2026-10-02"]'));
  expect(screen.getByText(/2026-10-02.*实收金额未授权/)).toBeTruthy();
});

test('negative net receipts keep their real sign and are marked as refunds rather than positive amount tiers', () => {
  render(
    <HomeHeatmap
      period={{ mode: 'quarter', year: 2026, quarter: 'Q4' }}
      rows={[{ date: '2026-10-01', amount: -1200, count: -2 }]}
      cutoff="2026-11-12"
      onPeriodChange={vi.fn()}
    />,
  );
  const cell = document.querySelector('[data-date="2026-10-01"]');
  expect(cell.classList.contains('negative')).toBe(true);
  expect(cell.className).not.toMatch(/heat-[1-5]/);
  fireEvent.click(cell);
  expect(document.querySelector('#home-day-detail').textContent).toContain(
    '净退款 -0.1 万元',
  );
});

test('amount and natural-day change modes have explicit separate legends and details without changing dates', () => {
  render(
    <HomeHeatmap
      period={{ mode: 'quarter', year: 2026, quarter: 'Q4' }}
      rows={[
        { date: '2026-10-01', amount: 100, count: 1 },
        { date: '2026-10-02', amount: 120, count: 2 },
        { date: '2026-10-04', amount: 90, count: 2 },
      ]}
      cutoff="2026-11-12"
      onPeriodChange={vi.fn()}
    />,
  );
  expect(
    screen.getByRole('button', { name: '金额' }).getAttribute('aria-pressed'),
  ).toBe('true');
  expect(document.querySelectorAll('.mh-day[data-date]')).toHaveLength(92);
  fireEvent.click(screen.getByRole('button', { name: '日环比' }));
  fireEvent.click(document.querySelector('[data-date="2026-10-02"]'));
  expect(document.querySelector('#home-day-detail').textContent).toContain(
    '日环比 +20.0%',
  );
  expect(
    document
      .querySelector('[data-date="2026-10-02"]')
      .classList.contains('heat-up-3'),
  ).toBe(true);
  fireEvent.click(document.querySelector('[data-date="2026-10-04"]'));
  expect(document.querySelector('#home-day-detail').textContent).toContain(
    '不可比',
  );
  expect(document.querySelector('.mh-heat-legend').textContent).toContain(
    '下跌',
  );
  expect(document.querySelector('.mh-heat-legend').textContent).toContain(
    '上涨',
  );
  expect(document.querySelectorAll('.mh-day[data-date]')).toHaveLength(92);
});

test('change mode compares a recorded current zero or negative to a positive natural-day base and never paints missing/masked/future', () => {
  render(
    <HomeHeatmap
      period={{ mode: 'quarter', year: 2026, quarter: 'Q4' }}
      rows={[
        { date: '2026-10-01', amount: 100 },
        { date: '2026-10-02', amount: 0 },
        { date: '2026-10-03', amount: 100 },
        { date: '2026-10-04', amount: -20 },
        { date: '2026-10-05', count: 2 },
        { date: '2026-11-13', amount: 200 },
      ]}
      cutoff="2026-11-12"
      onPeriodChange={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '日环比' }));
  const zero = document.querySelector('[data-date="2026-10-02"]');
  expect(zero.classList.contains('heat-down-5')).toBe(true);
  fireEvent.click(zero);
  expect(document.querySelector('#home-day-detail').textContent).toContain(
    '日环比 -100.0%',
  );
  const negative = document.querySelector('[data-date="2026-10-04"]');
  expect(negative.classList.contains('heat-down-5')).toBe(true);
  fireEvent.click(negative);
  expect(document.querySelector('#home-day-detail').textContent).toContain(
    '日环比 -120.0%',
  );
  for (const date of ['2026-10-05', '2026-10-06', '2026-11-13'])
    expect(
      document.querySelector(`[data-date="${date}"]`).className,
    ).not.toMatch(/heat-(up|down)-[1-5]/);
  fireEvent.click(document.querySelector('[data-date="2026-10-03"]'));
  expect(document.querySelector('#home-day-detail').textContent).toContain(
    '前一自然日非正值',
  );
});

test('net-refund amount legend is shown only in amount mode, while daily-change mode retains its own direction legend', () => {
  render(
    <HomeHeatmap
      period={{ mode: 'quarter', year: 2026, quarter: 'Q4' }}
      rows={[
        { date: '2026-10-01', amount: 100 },
        { date: '2026-10-02', amount: -20 },
      ]}
      cutoff="2026-11-12"
      onPeriodChange={vi.fn()}
    />,
  );
  expect(document.querySelector('.mh-heat-legend').textContent).toContain(
    '净退款',
  );
  expect(document.querySelector('.mh-heat-legend').textContent).toContain(
    '实收0',
  );
  fireEvent.click(screen.getByRole('button', { name: '日环比' }));
  expect(document.querySelector('.mh-heat-legend').textContent).not.toContain(
    '净退款',
  );
  expect(document.querySelector('.mh-heat-legend').textContent).not.toContain(
    '实收0',
  );
  expect(document.querySelector('.mh-heat-legend').textContent).toContain(
    '下跌',
  );
  expect(document.querySelector('.mh-heat-legend').textContent).toContain(
    '上涨',
  );
  expect(document.querySelector('.mh-heat-basis').textContent).toContain(
    '不可比',
  );
  fireEvent.click(screen.getByRole('button', { name: '金额' }));
  expect(document.querySelector('.mh-heat-legend').textContent).toContain(
    '净退款',
  );
  expect(document.querySelector('.mh-heat-legend').textContent).toContain(
    '实收0',
  );
});

test.each([false, true])('年度日历只在选中格进入两侧 6px 安全区时横滚，减弱动效 %s', (reduce) => {
  vi.stubGlobal('matchMedia', () => ({ matches: reduce }));
  try {
    const props = { period: { mode: 'year', year: 2026 }, rows: [], cutoff: '2026-12-31', onSelectDate: vi.fn() };
    const { container, rerender } = render(<HomeHeatmap {...props} selectedDate={null} />);
    const viewport = container.querySelector('.mh-heat-scroll');
    Object.defineProperties(viewport, { scrollWidth: { value: 700 }, clientWidth: { value: 300 } });
    viewport.getBoundingClientRect = () => ({ left: 20, right: 320 });
    viewport.scrollBy = vi.fn();
    const select = (date, left) => {
      container.querySelector('[data-date="' + date + '"]').getBoundingClientRect = () => ({ left, right: left + 10 });
      rerender(<HomeHeatmap {...props} selectedDate={date} />);
    };
    select('2026-05-04', 120);
    select('2026-05-05', 26);
    select('2026-05-06', 304);
    expect(viewport.scrollBy).not.toHaveBeenCalled();
    select('2026-05-07', 24);
    select('2026-05-08', 306);
    select('2026-11-01', 480);
    select('2026-01-01', -80);
    const behavior = reduce ? 'instant' : 'smooth';
    expect(viewport.scrollBy.mock.calls).toEqual([
      [{ left: -2, behavior }], [{ left: 2, behavior }],
      [{ left: 176, behavior }], [{ left: -106, behavior }],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
