import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
const state = vi.hoisted(() => ({ props: null }));
vi.mock('antd', () => ({ Modal: props => { state.props = props; return <div />; }, Form: { Provider: ({ children }) => children } }));
import SurfaceModal from './SurfaceModal';
afterEach(cleanup);
test('reduced motion disables rc-motion itself, not merely its CSS animation', () => {
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener(){}, removeEventListener(){} }));
  render(<MemoryRouter initialEntries={['/kpis']} future={{ v7_startTransition:true,v7_relativeSplatPath:true }}><SurfaceModal open title="test" /></MemoryRouter>);
  expect(state.props.transitionName).toBe(''); expect(state.props.maskTransitionName).toBe('');
});
// 2026-10 精修层收编：没有路由白名单了，曾经漏在名单外的 /insights 与未知路由同样拿到统一外壳
test('every route (incl. formerly unlisted ones) gets the unified modal shell and reduced-motion handling', () => {
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener(){}, removeEventListener(){} }));
  for (const route of ['/insights', '/unlisted']) {
    render(<MemoryRouter initialEntries={[route]} future={{ v7_startTransition:true,v7_relativeSplatPath:true }}><SurfaceModal open transitionName="original" /></MemoryRouter>);
    expect(state.props.transitionName).toBe(''); expect(state.props.rootClassName).toContain('ui-modal');
    cleanup();
  }
});
