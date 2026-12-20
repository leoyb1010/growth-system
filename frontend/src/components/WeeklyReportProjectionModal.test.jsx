import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import WeeklyReportProjectionModal, { collectChapters } from './WeeklyReportProjectionModal';

afterEach(() => { cleanup(); vi.useRealTimers(); });

const html = `<div id="report">
  <div class="mast">周报</div><div data-section="summary">摘要</div>
  <div class="chapter" data-section="primary"><div class="head"><div class="h2">核心业务指标</div></div></div>
  <div data-section="secondary">其他指标</div>
  <div class="duo"><div data-section="highlights">亮点</div><div data-section="cps">渠道</div></div>
  <div data-section="keyChanges">变化</div>
  <div class="chapter" data-section="works"><div class="head"><div class="h2">重点工作汇报</div></div></div>
  <div data-section="achievementItems">成果</div>
  <div class="chapter" data-section="attentionItems"><div class="head"><div class="h2">风险决策与下周计划</div></div></div>
  <div data-section="nextWeekItems">下周</div><div data-section="nextFocus">重点</div><div class="foot">说明</div>
</div>`;

test('从 DOM 聚合可见章，移除空双列、隐藏栏，页脚跟随最后一章', () => {
  const box = document.createElement('div');
  box.innerHTML = html;
  const groups = collectChapters(box.firstChild, { highlights: false, cps: false, keyChanges: false });
  expect(groups.map(g => g.title)).toEqual(['本周概览与摘要', '核心业务指标', '重点工作汇报', '风险决策与下周计划']);
  expect(groups[3].nodes.at(-1).className).toBe('foot');
  expect(box.querySelector('.duo')).toBeNull();
});

test('16:9 投屏键盘翻章、直达、视图切换、控制栏淡隐、退出还焦', () => {
  vi.useFakeTimers();
  const trigger = document.createElement('button');
  document.body.appendChild(trigger);
  trigger.focus();
  const close = vi.fn();
  const { unmount } = render(<WeeklyReportProjectionModal html={html} sections={{}} onClose={close} />);
  const screenBox = document.querySelector('.weekly-screen');
  Object.defineProperties(screenBox, { clientWidth: { value: 1920 }, clientHeight: { value: 1080 } });
  const frame = screen.getByTitle('投屏周报');
  const doc = frame.contentDocument;
  doc.body.innerHTML = html;
  Object.defineProperty(doc.getElementById('report'), 'scrollHeight', { value: 608 });
  fireEvent.load(frame);
  const key = value => fireEvent.keyDown(window, { key: value });
  expect(frame.width).toBe('1080');
  expect(parseFloat(frame.parentElement.style.width)).toBeLessThanOrEqual(1920);
  expect(parseFloat(frame.parentElement.style.height)).toBeLessThanOrEqual(1080);
  expect(screen.getByText('1 / 5 本周概览与摘要')).toBeTruthy();
  key('ArrowRight');
  expect(screen.getByText('2 / 5 核心业务指标')).toBeTruthy();
  expect(doc.querySelector('.mast').style.display).toBe('none');
  key('ArrowLeft');
  expect(doc.querySelector('.mast').style.display).toBe('');
  key('PageDown');
  key('PageUp');
  key('4');
  expect(screen.getByText('4 / 5 重点工作汇报')).toBeTruthy();
  expect(doc.getElementById('report').style.counterReset).toBe('chapter 1');
  key('s');
  expect(doc.querySelector('.mast').style.display).toBe('');
  expect(screen.getByText('章节分页')).toBeTruthy();
  key('h');
  expect(document.querySelector('.weekly-controls').dataset.shown).toBe('false');
  fireEvent.pointerMove(screen.getByRole('dialog'));
  expect(document.querySelector('.weekly-controls').dataset.shown).toBe('true');
  act(() => vi.advanceTimersByTime(3000));
  expect(document.querySelector('.weekly-controls').dataset.shown).toBe('false');
  key('h');
  key('f');
  expect(screen.getByText('视口铺满')).toBeTruthy();
  key('Escape');
  expect(close).toHaveBeenCalledTimes(1);
  unmount();
  expect(document.activeElement).toBe(trigger);
  trigger.remove();
});

function load(sections = {}, height = 1600) {
  const close = vi.fn();
  render(<WeeklyReportProjectionModal html={html} sections={sections} onClose={close} />);
  const frame = screen.getByTitle('投屏周报');
  const doc = frame.contentDocument;
  doc.body.innerHTML = html;
  const box = document.querySelector('.weekly-screen');
  Object.defineProperties(box, {
    clientHeight: { value: 780 }, clientWidth: { value: 1800 }, scrollHeight: { value: height },
  });
  Object.defineProperty(doc.getElementById('report'), 'scrollHeight', { value: height });
  box.scrollBy = vi.fn(({ top }) => { box.scrollTop = Math.min(height - 780, Math.max(0, box.scrollTop + top)); });
  fireEvent.load(frame);
  return { box, doc, close, frame, controls: document.querySelector('.weekly-controls') };
}

test('捕获全局命令，退出原生全屏回到同一章，第二次 Esc 才退出投屏', () => {
  const { close } = load();
  const surface = screen.getByRole('dialog');
  const background = vi.fn();
  window.addEventListener('keydown', background);
  try {
    for (const modifier of ['metaKey', 'ctrlKey']) {
      expect(fireEvent.keyDown(window, { key: 'K', [modifier]: true })).toBe(false);
    }
    expect(background).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: '3' });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: surface });
    fireEvent(document, new Event('fullscreenchange'));
    const exit = vi.fn(async () => {
      delete document.fullscreenElement;
      fireEvent(document, new Event('fullscreenchange'));
    });
    document.exitFullscreen = exit;
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(exit).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(surface);
    expect(screen.getByText(/3 \/ 5/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(close).toHaveBeenCalledOnce();
  } finally {
    delete document.fullscreenElement;
    delete document.exitFullscreen;
    window.removeEventListener('keydown', background);
  }
});

test('按键唤醒，悬停或聚焦时持续显示，翻页笔先滚动长章，边界再翻章', () => {
  vi.useFakeTimers();
  const { box, controls, frame } = load({}, 1300);
  const key = key => fireEvent.keyDown(window, { key });
  const idle = () => act(() => vi.advanceTimersByTime(3200));
  idle();
  expect(controls.dataset.shown).toBe('false');
  key('PageDown');
  expect(controls.dataset.shown).toBe('true');
  expect(box.scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 585 }));
  expect(screen.getByText(/1 \/ 5/)).toBeTruthy();
  fireEvent.scroll(box);
  expect(screen.queryByText(/本章还有内容/)).toBeNull();
  key(' ');
  expect(screen.getByText(/2 \/ 5/)).toBeTruthy();
  expect(screen.getByText(/本章还有内容/)).toBeTruthy();
  expect(frame.parentElement.style.width).toBe('1080px');
  key(' ');
  key('PageUp');
  expect(screen.getByText(/2 \/ 5/)).toBeTruthy();
  key('PageUp');
  expect(screen.getByText(/1 \/ 5/)).toBeTruthy();
  fireEvent.pointerEnter(controls);
  idle();
  expect(controls.dataset.shown).toBe('true');
  const quit = screen.getByRole('button', { name: '退出投屏' });
  act(() => quit.focus());
  fireEvent.pointerLeave(controls);
  idle();
  expect(controls.dataset.shown).toBe('true');
  act(() => quit.blur());
  idle();
  expect(controls.dataset.shown).toBe('false');
  key('ArrowRight');
  expect(controls.dataset.shown).toBe('true');
});

test('顶部两栏隐藏时刊头并入首个有内容的章节，全部关闭不显示虚假页码', () => {
  const root = document.createElement('div');
  root.innerHTML = html;
  const chapters = collectChapters(root.firstChild, { headline: false, summary: false });
  expect(chapters).toHaveLength(4);
  expect(chapters[0].title).toBe('核心业务指标');
  expect(chapters[0].nodes[0].className).toBe('mast');
  const off = Object.fromEntries([...html.matchAll(/data-section="(\w+)"/g)].map(([, k]) => [k, false]));
  load(off);
  expect(screen.getByText(/全部栏目已隐藏/)).toBeTruthy();
  expect(screen.queryByText(/1 \/ 0/)).toBeNull();
  expect(screen.getByRole('button', { name: '下一章' }).disabled).toBe(true);
});

test('窄竖屏从顶端开始全卷滚动', () => {
  const original = window.innerWidth;
  try {
    window.innerWidth = 390;
    const { box } = load();
    expect(screen.getByText('章节分页')).toBeTruthy();
    expect(box.scrollTop).toBe(0);
  } finally { window.innerWidth = original; }
});
