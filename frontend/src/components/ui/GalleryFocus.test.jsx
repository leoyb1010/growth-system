import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ProjectGallery from './ProjectGallery';
import GalleryDetail from './GalleryDetail';

vi.mock('../../hooks/useReducedMotion', () => ({ default: () => false }));
const items = [1, 2, 3].map(id => ({ id, name: `审计合成项目 ${id}`, progress_pct: id * 10 }));

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  vi.stubGlobal('requestAnimationFrame', callback => setTimeout(() => callback(performance.now() + 1000), 1));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const advance = () => act(() => { vi.advanceTimersByTime(4600); });

test('historical scope never turns an uncomputed deviation into an all-clear claim', () => {
  render(<GalleryDetail project={items[0]} index={0} total={1} deviation={null} />);
  expect(screen.getByText(/当前目标偏差请回到当前季度查看/)).toBeTruthy();
  expect(screen.queryByText('各项指标均不落后于时间进度')).toBeNull();
});

test('keyboard focus on the gallery pauses autoplay until focus leaves', () => {
  const selected = vi.fn();
  render(<ProjectGallery items={items} onSelect={selected} />);
  selected.mockClear();
  const gallery = screen.getByRole('listbox');
  fireEvent.focus(gallery);
  advance();
  expect(selected).not.toHaveBeenCalled();
  fireEvent.blur(gallery, { relatedTarget: document.body });
  advance();
  expect(selected).toHaveBeenCalledWith(1);
});

function DetailHarness({ onUpdate }) {
  const [selected, setSelected] = useState(0);
  const [paused, setPaused] = useState(false);
  return <>
    <ProjectGallery items={items} onSelect={setSelected} paused={paused} />
    <GalleryDetail project={items[selected]} index={selected} total={items.length}
      onHoverChange={setPaused} onUpdate={onUpdate} onOpen={() => {}} />
  </>;
}

test('focused detail action keeps the same project through autoplay and internal focus moves', () => {
  const update = vi.fn();
  render(<DetailHarness onUpdate={update} />);
  const open = screen.getByRole('button', { name: '在重点工作中打开' });
  const edit = screen.getByRole('button', { name: '更新进展' });
  fireEvent.focus(open);
  advance();
  fireEvent.blur(open, { relatedTarget: edit });
  fireEvent.focus(edit, { relatedTarget: open });
  advance();
  fireEvent.click(edit);
  expect(update).toHaveBeenCalledWith(items[0]);
  fireEvent.blur(edit, { relatedTarget: document.body });
  advance();
  fireEvent.click(edit);
  expect(update).toHaveBeenLastCalledWith(items[1]);
});

test('leaving the mouse does not resume autoplay while a detail action is focused', () => {
  const update = vi.fn();
  render(<DetailHarness onUpdate={update} />);
  const detail = screen.getByLabelText('智能详情');
  const edit = screen.getByRole('button', { name: '更新进展' });
  fireEvent.mouseEnter(detail);
  fireEvent.focus(edit);
  fireEvent.mouseLeave(detail);
  advance();
  fireEvent.click(edit);
  expect(update).toHaveBeenCalledWith(items[0]);
});

test('leaving keyboard focus does not resume autoplay while the detail is hovered', () => {
  const update = vi.fn();
  render(<DetailHarness onUpdate={update} />);
  const detail = screen.getByLabelText('智能详情');
  const edit = screen.getByRole('button', { name: '更新进展' });
  fireEvent.mouseEnter(detail);
  fireEvent.focus(edit);
  fireEvent.blur(edit, { relatedTarget: document.body });
  advance();
  fireEvent.click(edit);
  expect(update).toHaveBeenCalledWith(items[0]);
  fireEvent.mouseLeave(detail);
  advance();
  fireEvent.click(edit);
  expect(update).toHaveBeenLastCalledWith(items[1]);
});

test('keyboard focus on a gallery navigation control also pauses autoplay', () => {
  const selected = vi.fn();
  render(<ProjectGallery items={items} onSelect={selected} />);
  selected.mockClear();
  fireEvent.focus(screen.getByRole('button', { name: '下一项' }));
  advance();
  expect(selected).not.toHaveBeenCalled();
});

test('focusing a detail action cancels an autoplay frame already queued', () => {
  const update = vi.fn();
  render(<DetailHarness onUpdate={update} />);
  // The 4.5s interval has started its animation, but its first frame has not run.
  act(() => { vi.advanceTimersByTime(4500); });
  const edit = screen.getByRole('button', { name: '更新进展' });
  fireEvent.focus(edit);
  act(() => { vi.advanceTimersByTime(500); });
  fireEvent.click(edit);
  expect(update).toHaveBeenCalledWith(items[0]);
});

test('focus pauses autoplay but still allows explicit keyboard and button navigation', () => {
  const selected = vi.fn();
  render(<ProjectGallery items={items} onSelect={selected} />);
  selected.mockClear();
  const gallery = screen.getByRole('listbox');
  fireEvent.focus(gallery);
  fireEvent.keyDown(gallery, { key: 'ArrowRight' });
  act(() => { vi.advanceTimersByTime(500); });
  expect(selected).toHaveBeenLastCalledWith(1);
  const next = screen.getByRole('button', { name: '下一项' });
  fireEvent.blur(gallery, { relatedTarget: next });
  fireEvent.focus(next, { relatedTarget: gallery });
  fireEvent.click(next);
  act(() => { vi.advanceTimersByTime(500); });
  expect(selected).toHaveBeenLastCalledWith(2);
  selected.mockClear();
  advance();
  expect(selected).not.toHaveBeenCalled();
});
