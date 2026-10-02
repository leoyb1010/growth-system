import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import ProjectFilterBar, { LENSES } from './ProjectFilterBar';

afterEach(cleanup);
const counts = { all: 2, risk: 1, due: 0, low: 0, doing: 1, done: 0 };

function Filter({ onLens = () => {} }) {
  const [lens, setLens] = useState('all');
  return <ProjectFilterBar lens={lens} onLens={next => { setLens(next); onLens(next); }}
    counts={counts} view="list" onView={() => {}} onOpenAll={() => {}} />;
}

test('omitting optional counts does not repeatedly rerender the indicator', () => {
  render(<ProjectFilterBar lens="all" onLens={() => {}} view="list" onView={() => {}} onOpenAll={() => {}} />);
  expect(screen.getAllByRole('tab')).toHaveLength(LENSES.length);
});

function expectActive(index) {
  const tabs = screen.getAllByRole('tab');
  tabs.forEach((tab, i) => {
    expect(tab.tabIndex).toBe(i === index ? 0 : -1);
    expect(tab.getAttribute('aria-selected')).toBe(String(i === index));
  });
  return tabs[index];
}

test('the selected lens is the only tab stop, including after a mouse selection', () => {
  render(<Filter />);
  expectActive(0);
  fireEvent.click(screen.getAllByRole('tab')[3]);
  expectActive(3);
});

test('Left and Right select and focus the adjacent lens, wrapping both ends', () => {
  const onLens = vi.fn();
  render(<Filter onLens={onLens} />);
  screen.getAllByRole('tab')[0].focus();
  fireEvent.keyDown(document.activeElement, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(expectActive(1));
  fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(expectActive(0));
  fireEvent.keyDown(document.activeElement, { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(expectActive(LENSES.length - 1));
  fireEvent.keyDown(document.activeElement, { key: 'ArrowRight' });
  expect(document.activeElement).toBe(expectActive(0));
  expect(onLens.mock.calls.map(([value]) => value)).toEqual(['risk', 'all', 'done', 'all']);
});

test('Home and End focus the edges and handled keys prevent scrolling; Tab is not trapped', () => {
  render(<Filter />);
  const first = screen.getAllByRole('tab')[0];
  first.focus();
  expect(fireEvent.keyDown(first, { key: 'End' })).toBe(false);
  expect(document.activeElement).toBe(expectActive(LENSES.length - 1));
  expect(fireEvent.keyDown(document.activeElement, { key: 'Home' })).toBe(false);
  expect(document.activeElement).toBe(expectActive(0));
  expect(fireEvent.keyDown(document.activeElement, { key: 'Tab' })).toBe(true);
  expectActive(0);
});
