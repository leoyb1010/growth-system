import { renderHook, act, cleanup } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
const fixture = vi.hoisted(() => ({
  user: null, list: vi.fn(), load: vi.fn(), remove: vi.fn(),
  badge: vi.fn(async () => ({ code: 0, data: { totalBadge: 1 } })),
}));
vi.mock('./useAuth', () => ({ useAuth: () => ({ user: fixture.user }) }));
vi.mock('../services/aiService', () => ({
  fetchConversations: fixture.list, fetchConversationMessages: fixture.load, deleteConversation: fixture.remove,
  fetchBadgeSummary: fixture.badge, fetchAIPanel: vi.fn(), fetchAIAnalyze: vi.fn(), fetchAIChat: vi.fn(), fetchAIBriefing: vi.fn(),
}));
import useAIAssistant from './useAIAssistant';
afterEach(() => { cleanup(); sessionStorage.clear(); fixture.badge.mockClear(); });
test('read-only channel does not request AI badges or open an unauthorized drawer',async()=>{
  fixture.user={id:1,role:'cps_channel_viewer'};
  const {result}=renderHook(()=>useAIAssistant());
  await act(async()=>{await result.current.refreshBadge('/cps');result.current.openDrawer('free_ask')});
  expect(fixture.badge).not.toHaveBeenCalled(); expect(result.current.open).toBe(false);
});
test('authorized AI badge requests remain available',async()=>{
  fixture.user={id:2,role:'admin'};const {result}=renderHook(()=>useAIAssistant());
  await act(async()=>{await result.current.refreshBadge('/')});expect(fixture.badge).toHaveBeenCalledOnce();
});

test('流式消息按账号恢复，新开对话忽略上一个流的结果', async () => {
  fixture.user = { id: 2, role: 'admin' };
  const { result, rerender } = renderHook(() => useAIAssistant());
  const details = {
    sources: [{ type: 'kpi', title: '新增' }], toolSteps: [{ id: 1, status: 'done' }],
    grounding: { flagged: 1 }, isMock: true,
  };
  await act(async () => {
    await result.current.sendChat('本周如何', null, null, true);
    await result.current.sendChat(null, null, null, false, { ...details, content: '答', conversationId: 123, followUps: ['为何'] });
  });
  const saved = JSON.parse(sessionStorage.getItem('ai_chat:2'));
  expect(saved.conversationId).toBe(123);
  expect(saved.messages[1]).toMatchObject({ ...details, suggestedFollowUps: ['为何'] });
  fixture.user = { id: 3, role: 'admin' };
  rerender();
  expect(result.current.chatHistory).toEqual([]);
  act(() => result.current.seedChat('接力问题', '接力回答'));
  expect(result.current.chatHistory.map(m => m.content)).toEqual(['接力问题', '接力回答']);
  fixture.user = { id: 2, role: 'admin' };
  rerender();
  expect(result.current.chatHistory).toEqual(saved.messages);
  const oldSend = result.current.sendChat;
  act(() => result.current.newConversation());
  await act(async () => { await oldSend(null, null, null, false, { content: '迟到', conversationId: 123 }); });
  expect(result.current.chatHistory).toEqual([]);
  expect(result.current.conversationId).toBeNull();
  expect(sessionStorage.getItem('ai_chat:2')).toBeNull();
});

test('历史对话列表、恢复、删除，先发后到的旧结果不能覆盖当前对话', async () => {
  fixture.user = { id: 2, role: 'admin' };
  const conversations = [{ id: 7, title: '项目' }];
  const messages = [{ role: 'assistant', content: '进展', suggestedFollowUps: ['下一步'] }];
  fixture.list.mockResolvedValueOnce({ code: 0, data: { conversations } });
  let resolveOld;
  fixture.load.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }))
    .mockResolvedValueOnce({ code: 0, data: { messages } });
  fixture.remove.mockResolvedValueOnce({ code: 0, data: { deleted: true } });
  const { result } = renderHook(() => useAIAssistant());
  await act(async () => {
    await result.current.refreshConversations();
    const old = result.current.loadConversation(6);
    await result.current.loadConversation(7);
    resolveOld({ code: 0, data: { messages: [] } });
    await old;
  });
  expect(result.current).toMatchObject({ conversations, conversationId: 7, chatHistory: messages });
  await act(async () => { await result.current.deleteConversation(7); });
  expect(result.current).toMatchObject({ conversations: [], conversationId: null, chatHistory: [] });
  expect(sessionStorage.getItem('ai_chat:2')).toBeNull();
});
