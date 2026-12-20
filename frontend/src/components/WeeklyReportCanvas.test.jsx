import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import WeeklyReportCanvas from './WeeklyReportCanvas';
import { api } from '../hooks/useAuth';

vi.mock('../hooks/useAuth', () => ({ api: { get: vi.fn() } }));
afterEach(() => {
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.removeProperty('--panel');
  cleanup();
});

const data = {
  meta: { title: '原题' },
  works: [{ _key: 'project_progress#4', now: '一、完成 45 万\n二、拓展', next: '下周安排' }],
  nextWeekItems: [{ focus: '下周安排', owner: '—' }],
  attentionItems: [{ owner: '—' }], achievementItems: [{ owner: '—' }],
};
const html = `<div id="report"><div data-edit="meta.title">原题</div>
  <div class="chapter" data-section="works"><div data-item="project_progress#4">
    <div data-edit="works.0.now" data-multiline="1"><div class="ln"><strong class="emph">45 万</strong></div></div>
    <div data-edit="nextWeekItems.0.focus" data-multiline="1" data-repeat-of="works.0.next"></div>
    <span data-edit="nextWeekItems.0.owner">—</span>
    <span data-edit="attentionItems.0.owner"></span>
    <span data-edit="achievementItems.0.owner"></span>
  </div></div></div>`;

async function mount() {
  const onEdit = vi.fn();
  const ref = React.createRef();
  const props = { ref, reportId: 4, editing: true, onEdit, draft: { sections: {}, hidden: {}, overrides: {} } };
  api.get.mockResolvedValue({ code: 0, data: { data, baseData: { ...data, meta: { title: '自动生成的原题' } }, html } });
  const { rerender } = render(<WeeklyReportCanvas {...props} />);
  const frame = await screen.findByTitle('周报');
  // jsdom 不加载 srcdoc，模拟浏览器交给宿主的静态 document。
  const doc = frame.contentDocument;
  doc.body.innerHTML = html;
  fireEvent.load(frame);
  return { doc, ref, onEdit, field: path => doc.querySelector('[data-edit="' + path + '"]'),
    update: next => rerender(<WeeklyReportCanvas {...props} {...next} />) };
}

test('单行回车提交并失焦，中文输入法组字不提交，Esc 恢复，浏览态不再响应编辑', async () => {
  const { doc, field, onEdit, update } = await mount();
  const title = field('meta.title');
  title.focus();
  title.textContent = '新题';
  fireEvent.keyDown(title, { key: 'Enter', isComposing: true });
  expect(onEdit).not.toHaveBeenCalled();
  fireEvent.keyDown(title, { key: 'Enter' });
  expect(doc.activeElement).not.toBe(title);
  expect(onEdit).toHaveBeenCalledWith('meta.title', '新题');
  update({ draft: { sections: {}, hidden: {}, overrides: { meta: { title: '新题' } } } });
  title.focus();
  title.textContent = '放弃';
  fireEvent.keyDown(title, { key: 'Escape' });
  expect(title.textContent).toBe('新题');
  expect(onEdit).toHaveBeenCalledTimes(1);
  update({ editing: false });
  expect(title.textContent).toBe('原题');
  expect(doc.querySelector('[contenteditable], .__secbtn, .__hidebtn')).toBeNull();
});

test('多行从 data 回填，正常回车保留焦点，取消还原 .ln 和数字强调', async () => {
  const { field, doc, onEdit } = await mount();
  const now = field('works.0.now');
  now.focus();
  expect(now.textContent).toBe(data.works[0].now);
  expect(now.querySelector('.ln')).toBeNull();
  expect(fireEvent.keyDown(now, { key: 'Enter' })).toBe(true);
  expect(doc.activeElement).toBe(now);
  now.textContent += '\n新进展';
  fireEvent.keyDown(now, { key: 'Escape' });
  expect(onEdit).not.toHaveBeenCalled();
  expect(now.querySelector('.ln .emph').textContent).toBe('45 万');
  now.focus();
  now.textContent = '第一行\n第二行';
  fireEvent.keyDown(now, { key: 'Enter', ctrlKey: true });
  expect(onEdit).toHaveBeenCalledWith('works.0.now', '第一行\n第二行');
});

test('重复安排只写自己的路径，三类负责人均可从空白补录', async () => {
  const { field, onEdit } = await mount();
  const plan = field('nextWeekItems.0.focus');
  plan.focus();
  expect(plan.textContent).toBe('下周安排');
  plan.textContent = '独立安排';
  fireEvent.keyDown(plan, { key: 'Enter', metaKey: true });
  expect(onEdit).toHaveBeenNthCalledWith(1, 'nextWeekItems.0.focus', '独立安排');
  for (const group of ['nextWeekItems', 'attentionItems', 'achievementItems']) {
    const path = group + '.0.owner';
    const el = field(path);
    el.focus();
    expect(el.textContent).toBe('');
    el.textContent = '林一';
    act(() => el.blur());
    expect(onEdit).toHaveBeenLastCalledWith(path, '林一');
  }
});

test('暗色宿主不会污染纸面令牌，胶囊绝对定位且不增加栏目内边距', async () => {
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.style.setProperty('--panel', 'rgb(26 29 33)');
  const { doc } = await mount();
  const css = doc.querySelector('style').textContent;
  expect(css).not.toContain('--panel');
  expect(css).toContain('rgb(244 246 249)');
  expect(css).toContain('rgb(247 249 252)');
  expect(css).toContain('.emph { color:var(--edit-ink)');
  expect(css).not.toContain('padding-top');
  for (const button of doc.querySelectorAll('button')) {
    expect(doc.defaultView.getComputedStyle(button).position).toBe('absolute');
    expect(doc.defaultView.getComputedStyle(button).top).toBe(button.matches('.__secbtn') ? '-13px' : '-12px');
  }
});

test('浏览器原生选区改变了原文本节点，撤销仍能精确还原标题', async () => {
  const { field, update } = await mount();
  const title = field('meta.title');
  const original = title.firstChild;
  title.focus();
  original.data = '浏览器改写了原节点';
  title.textContent = '第二稿';
  fireEvent.keyDown(title, { key: 'Enter' });
  update({ draft: { sections: {}, hidden: {}, overrides: { meta: { title: '第二稿' } } } });
  update({ draft: { sections: {}, hidden: {}, overrides: {} } });
  expect(title.textContent).toBe('原题');
});

test('单行粘贴换行按空格处理，隐藏和恢复都以共享草稿为准', async () => {
  const { field, update, doc, onEdit } = await mount();
  const title = field('meta.title');
  title.focus();
  title.textContent = '新\n标题';
  fireEvent.input(title);
  fireEvent.keyDown(title, { key: 'Enter' });
  expect(onEdit).toHaveBeenCalledWith('meta.title', '新 标题');
  const onHide = vi.fn();
  update({ onHide, draft: { overrides: {}, hidden: { 'project_progress#4': true }, sections: { works: false } } });
  const button = doc.querySelector('.__hidebtn');
  expect(button.textContent).toBe('恢复显示');
  expect(doc.querySelector('.__secbtn').textContent).toBe('显示本栏');
  fireEvent.click(button);
  expect(onHide).toHaveBeenCalledWith('project_progress#4', false);
});

test('点击重复安排入口时主动将选区移入展开后的纯文本，首个字符不会落在旧坐标', async () => {
  const { field, doc } = await mount();
  const el = field('nextWeekItems.0.focus');
  expect(fireEvent.mouseDown(el, { button: 0 })).toBe(false);
  expect(doc.activeElement).toBe(el);
  expect(doc.getSelection().anchorNode).toBe(el);
  expect(el.textContent).toBe('下周安排');
});

test('按选区粘贴纯文本，中文组字保护，提交返回最新改写，静态投屏彻底脱离编辑器', async () => {
  const { ref, field, doc, onEdit } = await mount();
  const now = field('works.0.now');
  const next = { overrides: { works: { 'project_progress#4': { now: '1. 3 亿元\n2 人次 <b>文字</b>' } } }, sections: {}, hidden: {} };
  onEdit.mockReturnValue(next);
  now.focus();
  doc.getSelection().selectAllChildren(now);
  const getData = vi.fn(() => '1. 3\u00a0亿元\r\n2 人次 \u200b<b>文字</b>');
  expect(fireEvent.paste(now, { clipboardData: { getData } })).toBe(false);
  expect(getData).toHaveBeenCalledWith('text/plain');
  expect(now.querySelector('b')).toBeNull();
  fireEvent.keyDown(now, { key: 'Enter', ctrlKey: true, keyCode: 229 });
  expect(onEdit).not.toHaveBeenCalled();
  act(() => expect(ref.current.commitActive()).toBe(next));
  expect(onEdit).toHaveBeenCalledWith('works.0.now', next.overrides.works['project_progress#4'].now);
  expect(now.querySelectorAll('.ln .emph')).toHaveLength(2);
  expect(now.querySelector('.ln.plain').textContent).toContain('<b>文字</b>');
  const html = ref.current.snapshot();
  const copy = new DOMParser().parseFromString(html, 'text/html');
  expect(copy.querySelector('button, [contenteditable], [data-edit], [data-changed], [data-paper-edit], script')).toBeNull();
  expect(copy.querySelectorAll('.ln .emph')).toHaveLength(2);
  expect(doc.querySelector('.__hidebtn')).toBeTruthy();
});

test('单行粘贴折行，暂停确认及放弃输入不写历史，重置立即取自动原文', async () => {
  const { ref, doc, field, update, onEdit } = await mount();
  const title = field('meta.title');
  expect(['true', 'plaintext-only']).toContain(title.getAttribute('contenteditable'));
  title.focus();
  doc.getSelection().selectAllChildren(title);
  fireEvent.paste(title, { clipboardData: { getData: () => '甲\u200b\r\n乙' } });
  expect(title.textContent).toBe('甲 乙');
  ref.current.pauseActive(true);
  title.blur();
  expect(onEdit).not.toHaveBeenCalled();
  ref.current.pauseActive(false);
  expect(title.textContent).toBe('甲 乙');
  act(() => ref.current.discardActive());
  expect(title.textContent).toBe('原题');
  expect(onEdit).not.toHaveBeenCalled();
  update({ saved: { meta: { title: '原题' } } });
  expect(title.textContent).toBe('自动生成的原题');
  expect(title.dataset.placeholder).not.toBe('待恢复');
});
