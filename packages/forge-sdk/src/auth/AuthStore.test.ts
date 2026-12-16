import { describe, expect, test, vi } from 'vitest';
import { AuthStore, REFRESH_LOCK_NAME, type RefreshLockManager } from './AuthStore.ts';
import { AuthError, NetworkError, ServerError } from '../errors.ts';
import type { StorageAdapter } from '../adapters/StorageAdapter.ts';
import { STORAGE_KEY_REFRESH_TOKEN } from '../adapters/StorageAdapter.ts';

class MockStorage implements StorageAdapter {
  data: Record<string, string> = {};
  secure: Record<string, string> = {};
  get(k: string): string | null { return this.data[k] ?? null; }
  set(k: string, v: string): void { this.data[k] = v; }
  remove(k: string): void { delete this.data[k]; }
  getSecure(k: string): string | null { return this.secure[k] ?? null; }
  setSecure(k: string, v: string): void { this.secure[k] = v; }
  removeSecure(k: string): void { delete this.secure[k]; }
}

function makeStore(overrides: {
  refreshFn?: (t: string | null) => Promise<{ accessToken: string; expiresAtMs: number; refreshToken?: string; mediaToken?: string }>;
  nowMs?: () => number;
  nearExpiryBufferMs?: number;
} = {}) {
  const storage = new MockStorage();
  let time = 1000;
  const now = overrides.nowMs ?? (() => time);
  const refreshFn = overrides.refreshFn ?? vi.fn(async () => ({ accessToken: 'refreshed', expiresAtMs: time + 900_000 }));
  const store = new AuthStore({
    storage,
    refreshFn,
    nowMs: now,
    ...(overrides.nearExpiryBufferMs !== undefined ? { nearExpiryBufferMs: overrides.nearExpiryBufferMs } : {}),
  });
  return {
    store,
    storage,
    refreshFn,
    advance: (ms: number) => { time += ms; },
    setTime: (t: number) => { time = t; },
  };
}

describe('AuthStore set/get/clear', () => {
  test('setAccessToken stores token and expiry', () => {
    const { store } = makeStore();
    store.setAccessToken('tok', 10_000);
    expect(store.getAccessToken()).toBe('tok');
  });

  test('clearAccessToken wipes in-memory state only', () => {
    const { store, storage } = makeStore();
    storage.secure[STORAGE_KEY_REFRESH_TOKEN] = 'rt';
    store.setAccessToken('tok', 10_000);
    store.clearAccessToken();
    expect(store.getAccessToken()).toBeNull();
    expect(storage.secure[STORAGE_KEY_REFRESH_TOKEN]).toBe('rt');
  });
});

describe('AuthStore isNearExpiry', () => {
  test('returns true within buffer', () => {
    const { store } = makeStore({ nearExpiryBufferMs: 1000 });
    store.setAccessToken('tok', 1500);
    expect(store.isNearExpiry()).toBe(true);
  });

  test('returns false outside buffer', () => {
    const { store } = makeStore({ nearExpiryBufferMs: 1000 });
    store.setAccessToken('tok', 5000);
    expect(store.isNearExpiry()).toBe(false);
  });

  test('returns false when no token set', () => {
    const { store } = makeStore();
    expect(store.isNearExpiry()).toBe(false);
  });
});

describe('AuthStore ensureFreshToken', () => {
  test('returns current token when fresh', async () => {
    const refreshFn = vi.fn(async () => ({ accessToken: 'new', expiresAtMs: 9999 }));
    const { store } = makeStore({ refreshFn, nearExpiryBufferMs: 100 });
    store.setAccessToken('current', 10_000);
    const t = await store.ensureFreshToken();
    expect(t).toBe('current');
    expect(refreshFn).not.toHaveBeenCalled();
  });

  test('triggers refresh when near expiry', async () => {
    const refreshFn = vi.fn(async () => ({ accessToken: 'new', expiresAtMs: 50_000 }));
    const { store } = makeStore({ refreshFn, nearExpiryBufferMs: 1000 });
    store.setAccessToken('current', 1500);
    const t = await store.ensureFreshToken();
    expect(t).toBe('new');
    expect(refreshFn).toHaveBeenCalledTimes(1);
  });

  test('coalesces concurrent calls', async () => {
    let resolve!: (v: { accessToken: string; expiresAtMs: number }) => void;
    const refreshFn = vi.fn(() => new Promise<{ accessToken: string; expiresAtMs: number }>((r) => { resolve = r; }));
    const { store } = makeStore({ refreshFn, nearExpiryBufferMs: 1000 });
    store.setAccessToken('current', 1500);
    const a = store.ensureFreshToken();
    const b = store.ensureFreshToken();
    resolve({ accessToken: 'new', expiresAtMs: 50_000 });
    await Promise.all([a, b]);
    expect(refreshFn).toHaveBeenCalledTimes(1);
  });
});

describe('AuthStore forceRefresh', () => {
  test('always calls refreshFn even when token fresh', async () => {
    const refreshFn = vi.fn(async () => ({ accessToken: 'new', expiresAtMs: 9999 }));
    const { store } = makeStore({ refreshFn });
    store.setAccessToken('current', 9999);
    await store.forceRefresh();
    expect(refreshFn).toHaveBeenCalledTimes(1);
  });

  test('coalesces concurrent callers', async () => {
    let resolve!: (v: { accessToken: string; expiresAtMs: number }) => void;
    const refreshFn = vi.fn(() => new Promise<{ accessToken: string; expiresAtMs: number }>((r) => { resolve = r; }));
    const { store } = makeStore({ refreshFn });
    const a = store.forceRefresh();
    const b = store.forceRefresh();
    resolve({ accessToken: 'new', expiresAtMs: 9999 });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toBe(true);
    expect(rb).toBe(true);
    expect(refreshFn).toHaveBeenCalledTimes(1);
  });

  test('failure returns false and clears token', async () => {
    const refreshFn = vi.fn(async () => { throw new Error('no'); });
    const { store } = makeStore({ refreshFn });
    store.setAccessToken('current', 9999);
    const ok = await store.forceRefresh();
    expect(ok).toBe(false);
    expect(store.getAccessToken()).toBeNull();
  });

  test('after failure, next forceRefresh starts a new attempt (promise cleared)', async () => {
    let call = 0;
    const refreshFn = vi.fn(async () => {
      call++;
      if (call === 1) throw new Error('first fail');
      return { accessToken: 'second', expiresAtMs: 9999 };
    });
    const { store } = makeStore({ refreshFn });
    const first = await store.forceRefresh();
    expect(first).toBe(false);
    const second = await store.forceRefresh();
    expect(second).toBe(true);
    expect(store.getAccessToken()).toBe('second');
  });
});

describe('AuthStore refresh token storage', () => {
  test('setRefreshToken writes to storage.setSecure', () => {
    const { store, storage } = makeStore();
    store.setRefreshToken('rt');
    expect(storage.secure[STORAGE_KEY_REFRESH_TOKEN]).toBe('rt');
  });

  test('getRefreshToken reads from storage.getSecure', () => {
    const { store, storage } = makeStore();
    storage.secure[STORAGE_KEY_REFRESH_TOKEN] = 'stored';
    expect(store.getRefreshToken()).toBe('stored');
  });

  test('clearRefreshToken removes it', () => {
    const { store, storage } = makeStore();
    storage.secure[STORAGE_KEY_REFRESH_TOKEN] = 'x';
    store.clearRefreshToken();
    expect(storage.secure[STORAGE_KEY_REFRESH_TOKEN]).toBeUndefined();
  });

  test('refreshFn that returns a new refreshToken updates storage', async () => {
    const refreshFn = vi.fn(async () => ({
      accessToken: 'new-access',
      expiresAtMs: 9999,
      refreshToken: 'new-rt',
    }));
    const { store, storage } = makeStore({ refreshFn });
    await store.forceRefresh();
    expect(storage.secure[STORAGE_KEY_REFRESH_TOKEN]).toBe('new-rt');
  });

  test('refreshFn receives current refresh token', async () => {
    const refreshFn = vi.fn(async () => ({ accessToken: 'a', expiresAtMs: 9999 }));
    const { store, storage } = makeStore({ refreshFn });
    storage.secure[STORAGE_KEY_REFRESH_TOKEN] = 'existing-rt';
    await store.forceRefresh();
    expect(refreshFn).toHaveBeenCalledWith('existing-rt', expect.any(AbortSignal));
  });
});

describe('AuthStore expiry respects caller-provided value', () => {
  test('expiresAtMs is used literally', () => {
    const { store } = makeStore({ nearExpiryBufferMs: 60_000 });
    store.setAccessToken('t', 100_000);
    expect(store.isNearExpiry()).toBe(false);
  });
});

describe('AuthStore refresh outcomes', () => {
  test('a refused refresh is rejected and clears the access token', async () => {
    const { store } = makeStore({ refreshFn: async () => { throw new AuthError('bad token'); } });
    store.setAccessToken('old', 999_999);
    expect(await store.refresh()).toBe('rejected');
    expect(store.getAccessToken()).toBeNull();
  });

  test('offline, timeouts and 5xx are unreachable and keep the tokens', async () => {
    for (const err of [new TypeError('Network request failed'), new NetworkError('x'),
      new ServerError(500, 'boom'), Object.assign(new Error('aborted'), { name: 'AbortError' })]) {
      const { store, storage } = makeStore({ refreshFn: async () => { throw err; } });
      storage.secure[STORAGE_KEY_REFRESH_TOKEN] = 'rt';
      store.setAccessToken('old', 999_999);
      expect(await store.refresh()).toBe('unreachable');
      expect(store.getAccessToken()).toBe('old');
      expect(storage.secure[STORAGE_KEY_REFRESH_TOKEN]).toBe('rt');
      expect(await store.forceRefresh()).toBe(false);
    }
  });

  test('a refresh that never answers times out as unreachable and aborts its signal', async () => {
    vi.useFakeTimers();
    try {
      let seen: AbortSignal | undefined;
      const storage = new MockStorage();
      const store = new AuthStore({
        storage,
        refreshTimeoutMs: 5_000,
        refreshFn: (_rt, signal) => { seen = signal; return new Promise(() => {}); },
      });
      const p = store.refresh();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await p).toBe('unreachable');
      expect(seen?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AuthStore media token (URL-only, public-Forge L2)', () => {
  test('set with the access token, kept when omitted, cleared with it', () => {
    const { store } = makeStore();
    expect(store.getMediaToken()).toBeNull();
    store.setAccessToken('tok', 10_000, 'med');
    expect(store.getMediaToken()).toBe('med');
    store.setAccessToken('tok2', 20_000);
    expect(store.getMediaToken()).toBe('med');
    store.setAccessToken('tok3', 20_000, null);
    expect(store.getMediaToken()).toBeNull();
    store.setAccessToken('tok4', 20_000, 'med2');
    store.clearAccessToken();
    expect(store.getMediaToken()).toBeNull();
  });

  test('a refresh replaces it, and an old server without one clears it', async () => {
    const results = [
      { accessToken: 'a1', expiresAtMs: 900_000, mediaToken: 'm1' },
      { accessToken: 'a2', expiresAtMs: 900_000 },
    ];
    const { store } = makeStore({ refreshFn: vi.fn(async () => results.shift()!) });
    store.setAccessToken('a0', 10_000, 'm0');
    await store.forceRefresh();
    expect(store.getMediaToken()).toBe('m1');
    await store.forceRefresh();
    expect(store.getAccessToken()).toBe('a2');
    expect(store.getMediaToken()).toBeNull();
  });
});

// ─── E1: two web tabs share one refresh cookie ───────────────────────────────
// A fake server with one cookie jar shared by both "tabs": each refresh swaps the
// cookie for a new one, and a request still carrying the old one is refused (401),
// as the real server does inside its reuse grace window.
function cookieServer() {
  const state = { cookie: 'c0', current: 'c0', n: 0, revoked: false, calls: 0 };
  const refreshFn = async (): Promise<{ accessToken: string; expiresAtMs: number }> => {
    state.calls++;
    const sent = state.cookie;            // the browser attaches the jar's cookie now
    await new Promise((r) => setTimeout(r, 5));  // network
    if (state.revoked || sent !== state.current) throw new AuthError('refresh failed: 401');
    state.n++;
    state.current = `c${state.n}`;
    state.cookie = state.current;         // Set-Cookie updates the shared jar
    return { accessToken: `a${state.n}`, expiresAtMs: 999_999 };
  };
  return { state, refreshFn };
}

/** A Web Locks stand-in: one holder at a time per name, in request order. */
function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, cb: () => Promise<T>): Promise<T> {
      const prev = tails.get(name) ?? Promise.resolve();
      const next = prev.then(cb, cb);
      tails.set(name, next.catch(() => undefined));
      return next;
    },
  };
}

function webTab(refreshFn: () => Promise<{ accessToken: string; expiresAtMs: number }>,
                locks: ReturnType<typeof fakeLocks> | null) {
  return new AuthStore({ storage: new MockStorage(), refreshFn, cookieMode: true, locks, cookieRetryDelayMs: 20 });
}

describe('AuthStore cookie mode: two tabs refreshing at once (E1)', () => {
  test('before the fix (no cookie mode) the losing tab is signed out', async () => {
    const { refreshFn } = cookieServer();
    const a = new AuthStore({ storage: new MockStorage(), refreshFn });
    const b = new AuthStore({ storage: new MockStorage(), refreshFn });
    const outcomes = await Promise.all([a.refresh(), b.refresh()]);
    expect(outcomes.sort()).toEqual(['ok', 'rejected']);
  });

  test('with a shared lock both tabs end ok, one request each', async () => {
    const { state, refreshFn } = cookieServer();
    const locks = fakeLocks();
    const [ra, rb] = await Promise.all([webTab(refreshFn, locks).refresh(), webTab(refreshFn, locks).refresh()]);
    expect([ra, rb]).toEqual(['ok', 'ok']);
    expect(state.calls).toBe(2);
  });

  test('without Web Locks the refused tab retries once with the new cookie and ends ok', async () => {
    const { state, refreshFn } = cookieServer();
    const a = webTab(refreshFn, null);
    const b = webTab(refreshFn, null);
    const [ra, rb] = await Promise.all([a.refresh(), b.refresh()]);
    expect([ra, rb]).toEqual(['ok', 'ok']);
    expect(state.calls).toBe(3);
    expect(a.getAccessToken()).not.toBeNull();
    expect(b.getAccessToken()).not.toBeNull();
  });

  test('a real sign-out still ends rejected after the one retry', async () => {
    const { state, refreshFn } = cookieServer();
    state.revoked = true;
    const tab = webTab(refreshFn, fakeLocks());
    tab.setAccessToken('old', 999_999);
    expect(await tab.refresh()).toBe('rejected');
    expect(tab.getAccessToken()).toBeNull();
    expect(state.calls).toBe(2);
  });

  test('a 5xx is not retried and stays unreachable', async () => {
    const refreshFn = vi.fn(async () => { throw new ServerError(502, 'bad gateway'); });
    const tab = webTab(refreshFn, null);
    expect(await tab.refresh()).toBe('unreachable');
    expect(refreshFn).toHaveBeenCalledTimes(1);
  });

  test('takes the lock it is given, by one shared name; the phone never does', async () => {
    const request = vi.fn((_n: string, cb: () => Promise<unknown>) => cb()) as unknown as RefreshLockManager['request'];
    const { refreshFn } = cookieServer();
    const tab = new AuthStore({ storage: new MockStorage(), refreshFn, cookieMode: true, locks: { request } });
    expect(await tab.refresh()).toBe('ok');
    expect(request).toHaveBeenCalledWith(REFRESH_LOCK_NAME, expect.any(Function));
    const phone = new AuthStore({ storage: new MockStorage(), refreshFn, locks: { request } });
    await phone.refresh();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
