import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sharedRequest, invalidateSharedRequests } from './sharedRequest';

describe('sharedRequest', () => {
  beforeEach(() => invalidateSharedRequests());

  it('concurrent callers share one in-flight request', async () => {
    const fetcher = vi.fn(async () => ({ code: 0, data: 1 }));
    const [a, b] = await Promise.all([sharedRequest('k', fetcher), sharedRequest('k', fetcher)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it('reuses a successful result within the TTL and refetches after invalidation', async () => {
    const fetcher = vi.fn(async () => ({ code: 0 }));
    await sharedRequest('k', fetcher);
    await sharedRequest('k', fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    invalidateSharedRequests();
    await sharedRequest('k', fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('never caches failures or business errors', async () => {
    const failing = vi.fn(async () => { throw new Error('boom'); });
    await expect(sharedRequest('k', failing)).rejects.toThrow('boom');
    await expect(sharedRequest('k', failing)).rejects.toThrow('boom');
    expect(failing).toHaveBeenCalledTimes(2);
    const denied = vi.fn(async () => ({ code: 403 }));
    await sharedRequest('d', denied);
    await sharedRequest('d', denied);
    expect(denied).toHaveBeenCalledTimes(2);
  });

  it('expires after the TTL', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const fetcher = vi.fn(async () => ({ code: 0 }));
    await sharedRequest('k', fetcher, 100);
    now.mockReturnValue(1200);
    await sharedRequest('k', fetcher, 100);
    expect(fetcher).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });
});
