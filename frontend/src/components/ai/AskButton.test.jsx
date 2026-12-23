import React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * D7：卡片原位「问一下」—— 有 ai.use 才出现；点开是居中弹层（不是侧边抽屉），
 * 问题框预填「关于【卡片上下文】：」；回答走同一条流式接口。
 */
const auth = vi.hoisted(() => ({ value: null }));
const stream = vi.hoisted(() => ({ content: '', streamChat: vi.fn(() => Promise.resolve({ content: '答', error: null })) }));
vi.mock('../../hooks/useAuth', () => ({ useAuth: () => auth.value, api: {} }));
vi.mock('../../hooks/useAIContext', () => ({ default: () => ({ currentPage: 'dashboard' }) }));
vi.mock('../../hooks/useAIStream', () => ({ default: () => ({ streamChat: stream.streamChat, content: stream.content, isStreaming: false, abort: vi.fn() }) }));
vi.mock('./AIMarkdownContent', () => ({ default: ({ content }) => <div data-testid="md">{content}</div> }));

import AskButton from './AskButton';
import AskModal, { askPrefix } from './AskModal';

beforeAll(() => {
  window.matchMedia = window.matchMedia || ((q) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
});
const render = (ui) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>);
afterEach(() => { cleanup(); auth.value = null; stream.streamChat.mockClear(); stream.content = ""; delete window.__aiAssistant; });

describe('AskButton「问一下」', () => {
  it('没有 ai.use 权限 / 未登录 / 没有上下文：不渲染', () => {
    auth.value = null;
    const a = render(<AskButton context="本季 GMV 完成率 20.4%" />);
    expect(a.container.querySelector('.ask-btn')).toBeNull();
    a.unmount();
    auth.value = { user: { role: 'cps_channel_viewer' } };
    const b = render(<AskButton context="本季 GMV 完成率 20.4%" />);
    expect(b.container.querySelector('.ask-btn')).toBeNull();
    b.unmount();
    auth.value = { user: { role: 'admin' } };
    const c = render(<AskButton context="" />);
    expect(c.container.querySelector('.ask-btn')).toBeNull();
  });

  it('点击打开居中弹层，问题框预填卡片上下文；补半句话后发送走流式接口', async () => {
    auth.value = { user: { role: 'admin' } };
    render(<AskButton context="2026年 Q4 季度 部门 GMV，完成率 20.4%" />);
    const btn = screen.getByRole('button', { name: /问 AI/ });
    expect(btn.textContent).toBe('问一下');
    fireEvent.click(btn);
    const box = await screen.findByLabelText('你的问题', {}, { timeout: 8000 });
    expect(box.value).toBe('关于【2026年 Q4 季度 部门 GMV，完成率 20.4%】：');
    expect(askPrefix('X')).toBe('关于【X】：');
    // 居中弹层，不是抽屉
    expect(document.querySelector('.ant-drawer')).toBeNull();
    expect(document.querySelector('.ask-modal')).toBeTruthy();
    // 只有前缀时不发送
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    expect(stream.streamChat).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: `${box.value}为什么落后？` } });
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(stream.streamChat).toHaveBeenCalledWith('关于【2026年 Q4 季度 部门 GMV，完成率 20.4%】：为什么落后？', 'dashboard'));
  });
});

it('回答完成后将实际提交的问题与答案一起交给副驾驶并关闭弹层', async () => {
  const onClose = vi.fn();
  const continueChat = vi.fn();
  window.__aiAssistant = { continueChat };
  stream.content = '进度正常';
  render(<AskModal open context="项目" onClose={onClose} />);
  const box = screen.getByLabelText('你的问题');
  fireEvent.change(box, { target: { value: '关于【项目】：本周进度？' } });
  fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
  fireEvent.change(box, { target: { value: '未提交的新问题' } });
  fireEvent.click(await screen.findByText('在副驾驶继续追问'));
  expect(continueChat).toHaveBeenCalledWith('关于【项目】：本周进度？', '进度正常');
  expect(onClose).toHaveBeenCalledOnce();
});
