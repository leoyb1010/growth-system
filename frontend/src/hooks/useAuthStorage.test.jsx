import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import axios from 'axios';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.resetModules(); });

test('blocked browser storage cannot crash startup or prevent successful login/logout', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError'); });
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
  vi.spyOn(axios, 'post').mockRejectedValue({ response: { status: 401 } });
  const { AuthProvider, useAuth, api, getAccessToken } = await import('./useAuth');
  vi.spyOn(api, 'post').mockResolvedValue({ code: 0, data: { token: 'synthetic-access', user: { id: 1, name: 'Synthetic', role: 'admin' } } });
  function Consumer() {
    const { user, loading, login, logout } = useAuth();
    return <div><output>{loading ? 'loading' : user?.name || 'anonymous'}</output><button onClick={() => login('synthetic', 'synthetic')}>Sign in</button><button onClick={logout}>Sign out</button></div>;
  }
  render(<AuthProvider><Consumer /></AuthProvider>);
  await waitFor(() => expect(screen.getByText('anonymous')).toBeTruthy(), { timeout: 3000 });
  fireEvent.click(screen.getByText('Sign in'));
  await waitFor(() => expect(screen.getByText('Synthetic')).toBeTruthy());
  expect(getAccessToken()).toBe('synthetic-access');
  fireEvent.click(screen.getByText('Sign out'));
  await waitFor(() => expect(screen.getByText('anonymous')).toBeTruthy());
  expect(getAccessToken()).toBeNull();
});
