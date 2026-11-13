import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
const state = vi.hoisted(() => ({ user: null }));
vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({ user: state.user, loading: false }),
}));
import RequireMenu from './RequireMenu';
afterEach(cleanup);
for (const role of [
  'cps_admin',
  'cps_ops',
  'cps_channel_user',
  'cps_channel_viewer',
  'aso_admin',
  'aso_ops',
  'aso_viewer',
]) {
  test(`${role} cannot mount the management homepage through its existing menu boundary`, () => {
    state.user = { id: 1, role };
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            path="/"
            element={
              <RequireMenu menuKey="/">
                <span>管理首页不应挂载</span>
              </RequireMenu>
            }
          />
          <Route path="/cps" element={<span>CPS授权首页</span>} />
          <Route path="/aso" element={<span>ASO授权首页</span>} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.queryByText('管理首页不应挂载')).toBeNull();
    expect(
      screen.getByText(role.startsWith('cps') ? 'CPS授权首页' : 'ASO授权首页'),
    ).toBeTruthy();
  });
}
