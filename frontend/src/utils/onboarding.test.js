import { afterEach, expect, test, vi } from 'vitest';
import { dismissOnboarding } from './onboarding';
afterEach(() => { vi.restoreAllMocks(); sessionStorage.clear(); });
test('dismiss persists only session snooze and closes the onboarding dialog', () => {
  const close = vi.fn(); dismissOnboarding(close);
  expect(sessionStorage.getItem('leobms.onboardSnoozed')).toBe('1');
  expect(close).toHaveBeenCalledWith(false);
});
test('blocked session storage still permits closing onboarding', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Blocked', 'SecurityError'); });
  const close = vi.fn(); expect(() => dismissOnboarding(close)).not.toThrow();
  expect(close).toHaveBeenCalledWith(false);
});
