import React from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';

/**
 * 弹层提交锁（2026-09-23 v1.101.0）
 * 旧行为：8 个弹层有 onOk 没有 confirmLoading，慢网下连点两次就是两次写入。
 * 现在：onOk 返回 Promise 时外壳自动置 loading + 锁住；调用方显式给 confirmLoading 时以调用方为准。
 */
const state = vi.hoisted(() => ({ props: null }));
vi.mock('antd', () => ({ Modal: (props) => { state.props = props; return <div />; }, Form: { Provider: ({ children }) => children } }));
import SurfaceModal from './SurfaceModal';

afterEach(cleanup);
const wrap = (ui) => render(<MemoryRouter initialEntries={['/kpis']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{ui}</MemoryRouter>);

test('onOk 返回 Promise：落地前「确定」处于 loading，重复点击不再调用', async () => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let resolveSave;
  const onOk = vi.fn(() => new Promise((r) => { resolveSave = r; }));
  wrap(<SurfaceModal open onOk={onOk} />);
  expect(state.props.confirmLoading).toBe(false);
  await act(async () => { state.props.onOk(); });
  expect(state.props.confirmLoading).toBe(true);
  await act(async () => { state.props.onOk(); state.props.onOk(); });
  expect(onOk).toHaveBeenCalledTimes(1);
  await act(async () => { resolveSave(); });
  expect(state.props.confirmLoading).toBe(false);
  await act(async () => { state.props.onOk(); });
  expect(onOk).toHaveBeenCalledTimes(2);
});

test('失败也要解锁；调用方显式传入的 confirmLoading 优先', async () => {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const onOk = vi.fn(() => Promise.reject(new Error('boom')));
  wrap(<SurfaceModal open onOk={onOk} />);
  await act(async () => { state.props.onOk(); });
  expect(state.props.confirmLoading).toBe(false);
  cleanup();
  wrap(<SurfaceModal open onOk={() => {}} confirmLoading />);
  expect(state.props.confirmLoading).toBe(true);
  wrap(<SurfaceModal open />);
  expect(state.props.onOk).toBeUndefined();
});
