import React from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// 「准备周会」「AI 简报」先发分析再开抽屉：抽屉打开时若已有请求在途，不得再补发面板请求（否则分析结果被当过期丢掉）
vi.mock('../../hooks/useAuth', () => ({ api: { get: vi.fn(() => Promise.resolve({ code: 0, data: {} })), post: vi.fn() }, useAuth: () => ({ user: { id: 1, role: 'admin' } }) }));
vi.mock('../../hooks/useAIStream', () => ({ default: () => ({ isStreaming: false, streamContent: '', startStream: vi.fn(), abortStream: vi.fn() }) }));

import AIAssistantDrawer from './AIAssistantDrawer';

afterEach(cleanup);

const renderDrawer = (props) => render(
  <MemoryRouter><AIAssistantDrawer open activeMode="briefing_meeting" data={null} chatHistory={[]} onClose={() => {}} onModeChange={() => {}} onAction={() => {}} onChat={() => {}} {...props} /></MemoryRouter>,
);

test('有请求在途：打开抽屉不补发', () => {
  const onLoadPanel = vi.fn();
  renderDrawer({ loading: true, onLoadPanel });
  expect(onLoadPanel).not.toHaveBeenCalled();
});

test('没有请求在途且无数据：打开即加载当前模式', () => {
  const onLoadPanel = vi.fn();
  renderDrawer({ loading: false, onLoadPanel });
  expect(onLoadPanel).toHaveBeenCalledTimes(1);
  expect(onLoadPanel.mock.calls[0][0]).toBe('briefing_meeting');
});
