import React from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

/**
 * 未保存守卫（2026-09-23 v1.101.0）
 * 旧行为：PanelModal 把 maskClosable 写死为 true，点到弹层外面写了一半的进展就没了。
 * 现在：dirty 时遮罩不关、Esc/× 先确认；切页守卫里能查到这份脏内容。
 */
const state = vi.hoisted(() => ({ props: null, answer: null }));
// 2026-10-17 起守卫下沉到 SurfaceModal：这里截 antd Modal 最终拿到的 props，断言不变
vi.mock('antd', async (orig) => {
  const real = await orig();
  return { ...real, Modal: Object.assign((props) => { state.props = props; return <div>{props.children}</div>; }, { confirm: real.Modal.confirm }) };
});
vi.mock('../../utils/unsavedGuard', async (orig) => {
  const real = await orig();
  return { ...real, confirmDiscard: vi.fn(() => new Promise((r) => { state.answer = r; })) };
});
import PanelModal from './PanelModal';
import { pendingUnsaved, confirmDiscard } from '../../utils/unsavedGuard';

beforeEach(() => { confirmDiscard.mockClear(); state.answer = null; });
afterEach(cleanup);
const wrap = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);

test('干净时：点遮罩可关、关闭不询问、切页守卫为空', async () => {
  const onClose = vi.fn();
  wrap(<PanelModal open onClose={onClose}>x</PanelModal>);
  expect(state.props.maskClosable).toBe(true);
  expect(pendingUnsaved()).toBeNull();
  await act(async () => { await state.props.onCancel(); });
  expect(confirmDiscard).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('有改动时：遮罩不关；Esc/× 先确认，选「继续编辑」不关，选「放弃」才关；切页守卫能查到', async () => {
  const onClose = vi.fn();
  wrap(<PanelModal open dirty onClose={onClose}>x</PanelModal>);
  expect(state.props.maskClosable).toBe(false);
  expect(pendingUnsaved()).toBeTruthy();
  let pending;
  await act(async () => { pending = state.props.onCancel(); });
  expect(confirmDiscard).toHaveBeenCalledTimes(1);
  await act(async () => { state.answer(false); await pending; });
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => { pending = state.props.onCancel(); });
  await act(async () => { state.answer(true); await pending; });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('弹层关闭后切页守卫随之撤销', () => {
  const { rerender } = wrap(<PanelModal open dirty onClose={() => {}}>x</PanelModal>);
  expect(pendingUnsaved()).toBeTruthy();
  rerender(<MemoryRouter><PanelModal open={false} dirty onClose={() => {}}>x</PanelModal></MemoryRouter>);
  expect(pendingUnsaved()).toBeNull();
});
