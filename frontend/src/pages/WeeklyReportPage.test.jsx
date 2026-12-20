import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Modal, message } from 'antd';
import { applyDraft, keyedOverrides, mergeDraft, sectionDefinitions, writeField } from '../components/weeklyReportDraft';
import WeeklyReportPage from './WeeklyReportPage';

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock('../hooks/useAuth', () => ({
  api, getAccessToken: () => null, useAuth: () => ({ isAdmin: true, role: 'super_admin' }),
}));
vi.mock('../components/WeeklyReportCanvas', () => ({
  default: React.forwardRef(function TestCanvas({ editing, draft, onEdit, onLoaded, onHideSection, scale }, ref) {
    React.useImperativeHandle(ref, () => ({
      commitActive: () => draft, snapshot: () => '<div id="report">草稿快照</div>',
      pauseActive: () => {}, discardActive: () => {},
    }));
    return <>
      <button onClick={() => onLoaded(null, {
        html: '<div id="report"></div>',
        baseData: { works: [{ _key: 'project_progress#8', now: '真实原文' }] },
        data: { works: [{ _key: 'project_progress#8', now: '源文' }] },
        sectionDefs: [{ key: 'keyChanges', label: '本周变化（服务端）' }],
      })}>读取预览</button>
      {editing && <>
        <button onClick={() => onEdit('works.0.now', '画布改写')}>改写</button>
        <button onClick={() => onHideSection('keyChanges', true)}>隐藏变化</button>
        <span data-testid="draft" data-scale={scale}>{draft.overrides.works?.['project_progress#8']?.now}</span>
      </>}
    </>;
  }),
}));

const report = {
  id: 8, content: {
    content_rev: 9, project_progress: [{ id: 8, weekly_progress: '源文' }],
    png_sections: { attentionItems: false, achievementItems: false, nextWeekItems: false, future: false },
    png_overrides: { works: { 'project_progress#8': { now: '已有改写' } } },
  },
};
beforeEach(() => {
  window.matchMedia = vi.fn(query => ({ matches: query.includes('min-width'), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  api.get.mockReset().mockImplementation(async url => ({ code: 0, data: url.endsWith('/latest') ? report : [] }));
  api.put.mockReset().mockImplementation(async (_, body) => ({ code: 0, data: { content_json: body.content_json, content_rev: 10 } }));
});
afterEach(() => { message.destroy(); Modal.destroyAll(); cleanup(); });
async function edit() {
  render(<MemoryRouter initialEntries={['/weekly-reports']}><WeeklyReportPage /></MemoryRouter>);
  fireEvent.click(await screen.findByText('读取预览'));
  fireEvent.click(screen.getAllByRole('button', { name: '编辑内容' })[0]);
}
const click = name => fireEvent.click(screen.getByRole('button', { name }));

test('12 栏兜底，服务端标签优先，画布隐藏后在弹层恢复，保留未编辑的隐藏项', async () => {
  expect(sectionDefinitions()).toHaveLength(12);
  await edit();
  fireEvent.click(screen.getByText('隐藏变化'));
  click(/已隐藏 4 个栏目/);
  expect(screen.getAllByRole('switch')).toHaveLength(12);
  for (const name of ['本周变化（服务端）', '下周重点工作', '本周关注与风险', '新增成果']) {
    expect(screen.getByRole('switch', { name }).getAttribute('aria-checked')).toBe('false');
  }
  fireEvent.click(screen.getByRole('switch', { name: '下周重点工作' }));
  click('应用到画布');
  expect(screen.getByText('已修改 2 处')).toBeTruthy();
  click(/^保\s*存$/);
  await waitFor(() => expect(api.put).toHaveBeenCalledOnce());
  expect(api.put.mock.calls[0][1]).toMatchObject({ base_rev: 9, content_json: { png_sections: {
    keyChanges: false, attentionItems: false, achievementItems: false, nextWeekItems: true, future: false,
  } } });
  expect(screen.getByText(/已隐藏 3 个栏目/)).toBeTruthy();
});

test('批量面板读取画布改写，应用后能逐步撤销，整批重置须确认，保存保留版本号', async () => {
  await edit();
  fireEvent.click(screen.getByText('改写'));
  click('批量编辑');
  const now = await screen.findByLabelText('本周进展');
  expect(now.value).toBe('画布改写');
  fireEvent.change(now, { target: { value: '面板改写\n第二行' } });
  click('应用到画布');
  const value = () => screen.getByTestId('draft').textContent;
  expect(value()).toBe('面板改写\n第二行');
  click(/撤\s*销/);
  expect(value()).toBe('画布改写');
  click(/撤\s*销/);
  expect(value()).toBe('已有改写');
  expect(screen.getByText('已修改 0 处')).toBeTruthy();
  click('重置全部改写');
  expect(value()).toBe('已有改写');
  fireEvent.click(await screen.findByRole('button', { name: '重置全部' }));
  await waitFor(() => expect(value()).toBe(''));
  expect(screen.getByText('已修改 1 处')).toBeTruthy();
  click(/^保\s*存$/);
  await waitFor(() => expect(api.put).toHaveBeenCalledOnce());
  expect(api.put.mock.calls[0][1].base_rev).toBe(9);
  expect(api.put.mock.calls[0][1].content_json.png_overrides).toEqual({});
});

test('旧数组转为稳定键，点号定位键可单独恢复，隐藏风险条目不改源数据', () => {
  const rendered = { attentionItems: [{ _key: 'risk_and_warnings.risk_projects#42' }] };
  const overrides = keyedOverrides({ attentionItems: [{ owner: '甲', desc: '保留' }] }, rendered);
  const next = writeField(overrides, rendered, ['attentionItems', 0, 'owner'], undefined, overrides);
  expect(next).toEqual({ attentionItems: { 'risk_and_warnings.risk_projects#42': { desc: '保留' } } });
  const base = { risk_and_warnings: { risk_projects: [{ id: 42 }] } };
  const result = applyDraft(base, { overrides: next, sections: {}, hidden: { 'risk_and_warnings.risk_projects#42': true } });
  expect(result.risk_and_warnings.risk_projects[0]._hidden).toBe(true);
  expect(base.risk_and_warnings.risk_projects[0]._hidden).toBeUndefined();
});

test('编辑工具条提供草稿投屏和保存，Word、Markdown 禁用，恢复自动生成立即回显', async () => {
  await edit();
  const tools = document.querySelector('.weekly-tools.is-editing');
  expect(tools.textContent).toMatch(/保\s*存/);
  for (const name of [/导出 Word/, /导出 Markdown/, /导出图片/]) {
    expect(screen.getByRole('button', { name }).disabled).toBe(true);
  }
  click('投屏预览（草稿）');
  expect(screen.getByTitle('投屏周报').getAttribute('srcdoc')).toContain('草稿快照');
  click('退出投屏');
  click('批量编辑');
  click('恢复自动生成');
  expect(screen.getByLabelText('本周进展').value).toBe('真实原文');
  expect(screen.queryByText('待恢复')).toBeNull();
  click('应用到画布');
  click('批量编辑');
  expect(screen.getByLabelText('本周进展').value).toBe('真实原文');
});

test.each([true, false])('409 恢复后使用新版本，不静默覆盖其他人的字段，合并 %s', async merge => {
  await edit();
  api.put.mockRejectedValueOnce({ __status: 409, message: '版本冲突' });
  const fresh = { ...report.content, content_rev: 12, png_overrides: {
    meta: { title: '服务器标题' }, works: { 'project_progress#8': { now: '并发改写', owner: '新负责人' } },
  } };
  api.get.mockResolvedValueOnce({ code: 0, data: { id: 8, content: fresh } });
  fireEvent.click(screen.getByText('改写'));
  click(/^保\s*存$/);
  await screen.findByText('周报已被他人修改');
  click(merge ? '拉取最新周报并合并我的改写' : '放弃本地草稿并刷新');
  await waitFor(() => expect(api.get).toHaveBeenCalledTimes(3));
  fireEvent.click(screen.getByText('读取预览'));
  expect(api.put).toHaveBeenCalledOnce();
  if (!merge) {
    expect(screen.queryByTestId('draft')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: '编辑内容' })[0]);
    expect(screen.getByTestId('draft').textContent).toBe('并发改写');
    return;
  }
  expect(screen.getByTestId('draft').textContent).toBe('画布改写');
  click(/^保\s*存$/);
  await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
  expect(api.put.mock.calls[1][1]).toMatchObject({ base_rev: 12, content_json: { png_overrides: {
    meta: { title: '服务器标题' }, works: { 'project_progress#8': { now: '画布改写', owner: '新负责人' } },
  } } });
});

test('手机进入编辑直接使用原尺寸', async () => {
  const original = window.innerWidth;
  try {
    window.innerWidth = 390;
    await edit();
    expect(screen.getByTestId('draft').dataset.scale).toBe('actual');
  } finally { window.innerWidth = original; }
});

test('合并重置时仅删除原来的改写，保留其他人新补录的字段、栏目和稳定键', () => {
  const before = { overrides: { works: { 'project_progress#8': { now: '旧' } } }, sections: { primary: false }, hidden: {} };
  const local = { overrides: {}, sections: { primary: true }, hidden: { 'project_progress#8': true } };
  const latest = { overrides: { works: { 'project_progress#8': { now: '同字段', owner: '甲' }, 'project_progress#5': { now: '新增' } } },
    sections: { primary: false, secondary: false }, hidden: {} };
  expect(mergeDraft(before, local, latest)).toEqual({
    overrides: { works: { 'project_progress#8': { owner: '甲' }, 'project_progress#5': { now: '新增' } } },
    sections: { primary: true, secondary: false }, hidden: { 'project_progress#8': true },
  });
  expect(latest.overrides.works['project_progress#8'].now).toBe('同字段');
});
