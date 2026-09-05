import { renderHook, act, cleanup } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
const fixture = vi.hoisted(() => ({ user: null, badge: vi.fn(async () => ({code:0,data:{totalBadge:1}})) }));
vi.mock('./useAuth', () => ({ useAuth: () => ({user:fixture.user}) }));
vi.mock('../services/aiService', () => ({fetchBadgeSummary:fixture.badge,fetchAIPanel:vi.fn(),fetchAIAnalyze:vi.fn(),fetchAIChat:vi.fn(),fetchAIBriefing:vi.fn()}));
import useAIAssistant from './useAIAssistant';
afterEach(()=>{cleanup();fixture.badge.mockClear()});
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
