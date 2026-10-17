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
test('unlisted routes retain original Modal motion and styling', () => {
  window.matchMedia = vi.fn(() => ({ matches: true, addEventListener(){}, removeEventListener(){} }));
  render(<MemoryRouter initialEntries={['/unlisted']} future={{ v7_startTransition:true,v7_relativeSplatPath:true }}><SurfaceModal open transitionName="original" /></MemoryRouter>);
  expect(state.props.transitionName).toBe('original'); expect(state.props.rootClassName).not.toContain('ui-refined');
});
