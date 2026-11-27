import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import HomeCpsTrend from './HomeCpsTrend';

afterEach(cleanup);

test('keyboard steps across missing days announcing 未录入, Enter toggles selection, and pointercancel restores selection', () => {
  const onSelectDate = vi.fn();
  const rows = [
    { date: '2026-10-01', new_sign_amount: 10000, renewal_amount: 0, amount: 10000, count: 2 },
    // 2026-10-02 missing
    { date: '2026-10-03', new_sign_amount: 20000, renewal_amount: 0, amount: 18000, count: 3 },
  ];
  render(
    <HomeCpsTrend
      period={{ mode: 'quarter', year: 2026, quarter: 'Q4' }}
      rows={rows}
      cutoff="2026-10-03"
      selectedDate="2026-10-03"
      onSelectDate={onSelectDate}
    />,
  );
  const chart = screen.getByRole('img');
  expect(screen.getByTestId('home-cps-trend-readout').textContent).toContain('2026-10-03');
  expect(screen.getByTestId('home-cps-trend-readout').textContent).toContain('7日均线（按已录入日）');

  // ArrowLeft moves from Oct 3 onto missing Oct 2 (does NOT skip)
  fireEvent.keyDown(chart, { key: 'ArrowLeft' });
  expect(screen.getByTestId('home-cps-trend-readout').textContent).toContain('2026-10-02 · 未录入');

  // PointerCancel restores selectedDate (Oct 3)
  fireEvent.pointerCancel(chart);
  expect(screen.getByTestId('home-cps-trend-readout').textContent).toContain('2026-10-03');

  // Enter on already-selected Oct 3 toggles selection off (null)
  fireEvent.keyDown(chart, { key: 'Enter' });
  expect(onSelectDate).toHaveBeenCalledWith(null);
});
