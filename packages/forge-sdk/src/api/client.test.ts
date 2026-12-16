import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiClient } from './client.ts';
import { AuthStore } from '../auth/AuthStore.ts';
import type { StorageAdapter } from '../adapters/StorageAdapter.ts';
import type { UploadAdapter, UploadOptions, UploadResult } from '../adapters/UploadAdapter.ts';
import type { DownloadAdapter, DownloadOptions, DownloadResult } from '../adapters/DownloadAdapter.ts';
import {
  AuthError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NetworkError,
  NotFoundError,
  ServerError,
  SdkError,
} from '../errors.ts';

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

// Second argument of the Nth fetch call. vi.fn(async () => ...) infers a zero-arg
// signature, so read the call tuple through an explicit fetch shape.
function fetchInit(fn: { mock: { calls: unknown[][] } }, i = 0): RequestInit {
  return (fn.mock.calls[i] as [RequestInfo | URL, RequestInit])[1];
}

function mockResponse(init: {
  status: number;
  jsonBody?: unknown;
  textBody?: string;
}): Response {
  const { status, jsonBody, textBody } = init;
  const headers = new Headers({ 'content-type': 'application/json' });
  const body = textBody ?? (jsonBody !== undefined ? JSON.stringify(jsonBody) : undefined);
  return new Response(body ?? null, { status, headers });
}

type RefreshFn = (t: string | null) => Promise<{ accessToken: string; expiresAtMs: number; refreshToken?: string }>;

function makeClient(overrides: {
  fetchFn?: ReturnType<typeof vi.fn>;
  refreshFn?: RefreshFn;
  uploadAdapter?: UploadAdapter;
  downloadAdapter?: DownloadAdapter;
  nowMs?: () => number;
  credentialsMode?: 'include' | 'same-origin' | 'omit';
  onAuthFailure?: () => void;
  initialToken?: string;
  initialExpiresAt?: number;
  nearExpiryBufferMs?: number;
  requestTimeoutMs?: number;
} = {}) {
  const fetchFn = overrides.fetchFn ?? vi.fn();
  const refreshFn = overrides.refreshFn ?? vi.fn<RefreshFn>(async () => ({ accessToken: 'refreshed', expiresAtMs: Date.now() + 900_000 }));
  const authStore = new AuthStore({
    storage: new MockStorage(),
    refreshFn,
    ...(overrides.nowMs ? { nowMs: overrides.nowMs } : {}),
    ...(overrides.nearExpiryBufferMs !== undefined ? { nearExpiryBufferMs: overrides.nearExpiryBufferMs } : {}),
  });
  if (overrides.initialToken) {
    authStore.setAccessToken(overrides.initialToken, overrides.initialExpiresAt ?? Date.now() + 900_000);
  }
  const client = new ApiClient({
    baseUrl: '',
    credentialsMode: overrides.credentialsMode ?? 'include',
    authStore,
    fetchFn: fetchFn as unknown as typeof fetch,
    ...(overrides.uploadAdapter ? { uploadAdapter: overrides.uploadAdapter } : {}),
    ...(overrides.downloadAdapter ? { downloadAdapter: overrides.downloadAdapter } : {}),
    ...(overrides.onAuthFailure ? { onAuthFailure: overrides.onAuthFailure } : {}),
    ...(overrides.requestTimeoutMs !== undefined ? { requestTimeoutMs: overrides.requestTimeoutMs } : {}),
  });
  return { client, fetchFn, refreshFn, authStore };
}

beforeEach(() => {
  // vitest default (no fake timers)
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ApiClient headers', () => {
  test('GET attaches Authorization when token present', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 200, jsonBody: { ok: true } }));
    const { client } = makeClient({ fetchFn, initialToken: 'tok-abc' });
    await client.get('/api/v1/foo');
    expect(fetchFn).toHaveBeenCalledWith('/api/v1/foo', expect.objectContaining({
      method: 'GET',
      headers: expect.objectContaining({ Authorization: 'Bearer tok-abc' }),
    }));
  });

  test('GET without token has no Authorization header', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 200, jsonBody: {} }));
    // refreshFn fails, so ensureFreshToken cannot supply one.
    const refreshFn = vi.fn<RefreshFn>(async () => { throw new Error('no'); });
    const { client } = makeClient({ fetchFn, refreshFn });
    await client.get('/api/v1/foo').catch(() => { /* ignore */ });
    const opts = fetchInit(fetchFn);
    const headers = opts.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  test('credentialsMode is forwarded to fetch', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 200, jsonBody: {} }));
    const { client } = makeClient({ fetchFn, credentialsMode: 'omit', initialToken: 't' });
    await client.get('/api/v1/foo');
    expect(fetchInit(fetchFn)).toEqual(expect.objectContaining({ credentials: 'omit' }));
  });
});

describe('ApiClient response handling', () => {
  test('200 JSON is parsed and returned', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 200, jsonBody: { a: 1 } }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    const out = await client.get<{ a: number }>('/api/v1/x');
    expect(out).toEqual({ a: 1 });
  });

  test('204 returns undefined', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 204 }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    const out = await client.get('/api/v1/x');
    expect(out).toBeUndefined();
  });
});

describe('ApiClient 401 retry', () => {
  test('401 on protected path triggers forceRefresh and retries once', async () => {
    const fetchFn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    fetchFn.mockResolvedValueOnce(mockResponse({ status: 401 }));
    fetchFn.mockResolvedValueOnce(mockResponse({ status: 200, jsonBody: { ok: true } }));
    const refreshFn = vi.fn<RefreshFn>(async () => ({ accessToken: 'new-tok', expiresAtMs: Date.now() + 900_000 }));
    const { client } = makeClient({ fetchFn, refreshFn, initialToken: 'old' });
    await client.get('/api/v1/foo');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(refreshFn).toHaveBeenCalledTimes(1);
    const retryHeaders = fetchFn.mock.calls[1]![1]!.headers as Record<string, string>;
    expect(retryHeaders.Authorization).toBe('Bearer new-tok');
  });

  test('401 after failed refresh throws AuthError and calls onAuthFailure', async () => {
    const fetchFn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    fetchFn.mockResolvedValueOnce(mockResponse({ status: 401 }));
    const refreshFn = vi.fn<RefreshFn>(async () => { throw new Error('no'); });
    const onAuthFailure = vi.fn();
    const { client } = makeClient({ fetchFn, refreshFn, initialToken: 'old', onAuthFailure });
    await expect(client.get('/api/v1/foo')).rejects.toBeInstanceOf(AuthError);
    expect(onAuthFailure).toHaveBeenCalledTimes(1);
  });

  test('auth endpoints skip refresh and bypass retry', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 401, jsonBody: { error: 'bad' } }));
    const refreshFn = vi.fn<RefreshFn>(async () => ({ accessToken: 'x', expiresAtMs: Date.now() + 900_000 }));
    const { client } = makeClient({ fetchFn, refreshFn });
    await expect(client.post('/api/v1/auth/login', { u: 'x' })).rejects.toBeInstanceOf(AuthError);
    expect(refreshFn).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('ApiClient error mapping', () => {
  test('400 throws BadRequestError', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 400, jsonBody: { error: 'bad' } }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    await expect(client.get('/api/v1/x')).rejects.toBeInstanceOf(BadRequestError);
  });

  test('403 throws ForbiddenError', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 403, jsonBody: { error: 'no' } }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    await expect(client.get('/api/v1/x')).rejects.toBeInstanceOf(ForbiddenError);
  });

  test('404 throws NotFoundError', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 404, jsonBody: { error: 'nope' } }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    await expect(client.get('/api/v1/x')).rejects.toBeInstanceOf(NotFoundError);
  });

  test('409 throws ConflictError', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 409, jsonBody: { error: 'dupe' } }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    await expect(client.post('/api/v1/x', {})).rejects.toBeInstanceOf(ConflictError);
  });

  test('500 throws ServerError', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 500, jsonBody: { error: 'boom' } }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    await expect(client.get('/api/v1/x')).rejects.toBeInstanceOf(ServerError);
  });
});

describe('ApiClient proactive refresh', () => {
  test('near-expiry token triggers proactive refresh before request', async () => {
    let time = 1_000_000;
    const now = () => time;
    const fetchFn = vi.fn(async () => mockResponse({ status: 200, jsonBody: {} }));
    const refreshFn = vi.fn<RefreshFn>(async () => ({ accessToken: 'fresh', expiresAtMs: time + 900_000 }));
    const { client } = makeClient({
      fetchFn,
      refreshFn,
      nowMs: now,
      initialToken: 'old',
      initialExpiresAt: time + 500, // within 60s buffer
      nearExpiryBufferMs: 60_000,
    });
    await client.get('/api/v1/foo');
    expect(refreshFn).toHaveBeenCalledTimes(1);
    const hdr = fetchInit(fetchFn).headers as Record<string, string>;
    expect(hdr.Authorization).toBe('Bearer fresh');
  });
});

describe('ApiClient ensureFreshToken', () => {
  test('returns existing token when not near expiry (no refresh)', async () => {
    const time = 1_000_000;
    const now = () => time;
    const refreshFn = vi.fn<RefreshFn>(async () => ({
      accessToken: 'fresh',
      expiresAtMs: time + 900_000,
    }));
    const { client } = makeClient({
      refreshFn,
      nowMs: now,
      initialToken: 'tok',
      initialExpiresAt: time + 5 * 60_000, // 5 min ahead, well beyond 60s buffer
      nearExpiryBufferMs: 60_000,
    });
    const out = await client.ensureFreshToken();
    expect(out).toBe('tok');
    expect(refreshFn).not.toHaveBeenCalled();
  });

  test('triggers refresh when token is near expiry', async () => {
    const time = 1_000_000;
    const now = () => time;
    const refreshFn = vi.fn<RefreshFn>(async () => ({
      accessToken: 'fresh',
      expiresAtMs: time + 900_000,
    }));
    const { client } = makeClient({
      refreshFn,
      nowMs: now,
      initialToken: 'old',
      initialExpiresAt: time + 10_000, // 10s ahead, inside 60s buffer
      nearExpiryBufferMs: 60_000,
    });
    const out = await client.ensureFreshToken();
    expect(out).toBe('fresh');
    expect(refreshFn).toHaveBeenCalledTimes(1);
  });
});

describe('ApiClient upload adapter', () => {
  test('uploadFileWithProgress delegates to UploadAdapter with correct args', async () => {
    const uploaded: UploadOptions[] = [];
    const adapter: UploadAdapter = {
      async upload(opts: UploadOptions): Promise<UploadResult> {
        uploaded.push(opts);
        return { status: 200, body: JSON.stringify({ id: 42 }) };
      },
    };
    const { client } = makeClient({ uploadAdapter: adapter, initialToken: 'tk' });
    const fd = new FormData();
    const result = await client.uploadFileWithProgress<{ id: number }>('/api/v1/upload', fd);
    expect(result).toEqual({ id: 42 });
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0]!.url).toBe('/api/v1/upload');
    expect(uploaded[0]!.headers.Authorization).toBe('Bearer tk');
    expect(uploaded[0]!.credentialsMode).toBe('include');
  });

  test('upload 401 retries with refreshed token', async () => {
    const calls: UploadOptions[] = [];
    let call = 0;
    const adapter: UploadAdapter = {
      async upload(opts: UploadOptions): Promise<UploadResult> {
        calls.push(opts);
        call++;
        if (call === 1) return { status: 401, body: '' };
        return { status: 200, body: JSON.stringify({ ok: true }) };
      },
    };
    const refreshFn = vi.fn<RefreshFn>(async () => ({ accessToken: 'new', expiresAtMs: Date.now() + 900_000 }));
    const { client } = makeClient({ uploadAdapter: adapter, refreshFn, initialToken: 'old' });
    await client.uploadFileWithProgress('/api/v1/upload', new FormData());
    expect(calls).toHaveLength(2);
    expect(calls[1]!.headers.Authorization).toBe('Bearer new');
  });

  test('missing UploadAdapter throws SdkError', async () => {
    const { client } = makeClient({ initialToken: 't' });
    await expect(client.uploadFileWithProgress('/x', new FormData())).rejects.toBeInstanceOf(SdkError);
  });
});

describe('ApiClient uploadFile (multipart)', () => {
  // Node's undici FormData rejects a non-Blob append value, but React Native's
  // FormData accepts an { uri, name, type } descriptor — stub FormData so this
  // test exercises the descriptor path the way RN runs it.
  test('appends an RN file descriptor under fieldName and POSTs the FormData', async () => {
    const appended: Array<[string, unknown]> = [];
    class MockFormData {
      append(name: string, value: unknown): void {
        appended.push([name, value]);
      }
    }
    const origFormData = globalThis.FormData;
    // @ts-expect-error swap the global for the duration of this test
    globalThis.FormData = MockFormData;
    try {
      const fetchFn = vi.fn(async () =>
        mockResponse({ status: 200, jsonBody: { avatar_path: '/storage/avatars/x.png' } }),
      );
      const { client } = makeClient({ fetchFn, initialToken: 'tok' });
      const descriptor = { uri: 'file:///tmp/a.jpg', name: 'a.jpg', type: 'image/jpeg' };

      const res = await client.uploadFile<{ avatar_path: string }>(
        '/api/v1/users/me/avatar',
        descriptor,
        'avatar',
      );

      expect(res.avatar_path).toBe('/storage/avatars/x.png');
      expect(appended).toEqual([['avatar', descriptor]]);
      const opts = fetchInit(fetchFn);
      expect(opts.method).toBe('POST');
      expect(opts.body).toBeInstanceOf(MockFormData);
    } finally {
      globalThis.FormData = origFormData;
    }
  });
});

describe('ApiClient download adapter', () => {
  test('getBlob delegates to DownloadAdapter and returns {blob, filename}', async () => {
    const blob = { fake: 'blob' };
    const adapter: DownloadAdapter = {
      async download(_opts: DownloadOptions): Promise<DownloadResult> {
        return { status: 200, blob, filename: 'report.pdf' };
      },
    };
    const { client } = makeClient({ downloadAdapter: adapter, initialToken: 't' });
    const out = await client.getBlob('/api/v1/file/42');
    expect(out.blob).toBe(blob);
    expect(out.filename).toBe('report.pdf');
  });

  test('missing DownloadAdapter throws SdkError', async () => {
    const { client } = makeClient({ initialToken: 't' });
    await expect(client.getBlob('/x')).rejects.toBeInstanceOf(SdkError);
  });
});

describe('ApiClient.del', () => {
  test('sends DELETE with no body when body argument omitted', async () => {
    const fetchFn = vi.fn().mockResolvedValue(mockResponse({ status: 204 }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    await client.del('/api/v1/things/1');
    const init = fetchInit(fetchFn) as RequestInit & {
      headers: Record<string, string>;
    };
    expect(init.method).toBe('DELETE');
    expect(init.body).toBeUndefined();
    expect(init.headers['Content-Type']).toBeUndefined();
  });

  test('sends DELETE with serialized body and Content-Type when body provided', async () => {
    const fetchFn = vi.fn().mockResolvedValue(mockResponse({ status: 204 }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    await client.del('/api/v1/devices', { token: 'ExpoToken[abc]' });
    const init = fetchInit(fetchFn) as RequestInit & {
      headers: Record<string, string>;
    };
    expect(init.method).toBe('DELETE');
    expect(init.body).toBe(JSON.stringify({ token: 'ExpoToken[abc]' }));
    expect(init.headers['Content-Type']).toBe('application/json');
  });
});

describe('ApiClient.getText', () => {
  test('returns body text on 200 with Authorization header set', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 200, textBody: 'hello world' }));
    const { client } = makeClient({ fetchFn, initialToken: 'tok-abc' });
    const out = await client.getText('/api/v1/files/7/download');
    expect(out).toBe('hello world');
    const init = fetchInit(fetchFn) as RequestInit & { headers: Record<string, string> };
    expect(init.method).toBe('GET');
    expect(init.headers.Authorization).toBe('Bearer tok-abc');
  });

  test('on 401 calls forceRefresh, retries, and returns text', async () => {
    const fetchFn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    fetchFn.mockResolvedValueOnce(mockResponse({ status: 401 }));
    fetchFn.mockResolvedValueOnce(mockResponse({ status: 200, textBody: 'after-refresh' }));
    const refreshFn = vi.fn<RefreshFn>(async () => ({ accessToken: 'new-tok', expiresAtMs: Date.now() + 900_000 }));
    const { client } = makeClient({ fetchFn, refreshFn, initialToken: 'old' });
    const out = await client.getText('/api/v1/files/7/download');
    expect(out).toBe('after-refresh');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(refreshFn).toHaveBeenCalledTimes(1);
    const retryHeaders = fetchFn.mock.calls[1]![1]!.headers as Record<string, string>;
    expect(retryHeaders.Authorization).toBe('Bearer new-tok');
  });

  test('throws on a non-2xx after refresh fails', async () => {
    const fetchFn = vi.fn(async () => mockResponse({ status: 500, textBody: 'boom' }));
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    await expect(client.getText('/api/v1/files/7/download')).rejects.toBeInstanceOf(ServerError);
  });
});

describe('ApiClient timeouts and offline', () => {
  test('a request with no response fails as NetworkError after the timeout', async () => {
    vi.useFakeTimers();
    try {
      const fetchFn = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }));
      const { client } = makeClient({ fetchFn, initialToken: 't', requestTimeoutMs: 15_000 });
      const p = client.get('/api/v1/projects');
      const assertion = expect(p).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(15_000);
      await assertion;
      await expect(p).rejects.toBeInstanceOf(NetworkError);
    } finally {
      vi.useRealTimers();
    }
  });

  test('fetch failing offline becomes NetworkError', async () => {
    const fetchFn = vi.fn(async () => { throw new TypeError('Network request failed'); });
    const { client } = makeClient({ fetchFn, initialToken: 't' });
    await expect(client.get('/api/v1/projects')).rejects.toBeInstanceOf(NetworkError);
  });

  test('401 with the server unreachable for refresh keeps the session', async () => {
    const fetchFn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    fetchFn.mockResolvedValueOnce(mockResponse({ status: 401 }));
    const refreshFn = vi.fn<RefreshFn>(async () => { throw new TypeError('Network request failed'); });
    const onAuthFailure = vi.fn();
    const { client } = makeClient({ fetchFn, refreshFn, initialToken: 'old', onAuthFailure });
    await expect(client.get('/api/v1/foo')).rejects.toBeInstanceOf(NetworkError);
    expect(onAuthFailure).not.toHaveBeenCalled();
  });

  test('refreshSession reports the outcome', async () => {
    const { client } = makeClient({ refreshFn: async () => { throw new NetworkError('offline'); } });
    expect(await client.refreshSession()).toBe('unreachable');
    const ok = makeClient();
    expect(await ok.client.refreshSession()).toBe('ok');
    const refused = makeClient({ refreshFn: async () => { throw new AuthError('no'); } });
    expect(await refused.client.refreshSession()).toBe('rejected');
  });
});

describe('ApiClient getUrlToken (public-Forge L2)', () => {
  test('prefers the media token, never the login token, when the server sent one', () => {
    const { client } = makeClient({ initialToken: 'login-token' });
    // Older servers send no media token: fall back so links still work there.
    expect(client.getUrlToken()).toBe('login-token');
    client.setAccessToken('login-token', Date.now() + 900_000, 'media-token');
    expect(client.getUrlToken()).toBe('media-token');
    expect(client.getAccessToken()).toBe('login-token');
  });
});

describe('ApiClient error logging (P4)', () => {
  test('503 "not ready" logs at debug, other errors still warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const fetchFn = vi.fn(async () => mockResponse({ status: 503, jsonBody: { error: 'Visual track is being prepared' } }));
    const { client } = makeClient({ fetchFn, initialToken: 'tok' });
    await expect(client.get('/api/v1/media/1/visual')).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
    expect(debug.mock.calls.some((c) => String(c[1]).includes('503'))).toBe(true);

    fetchFn.mockImplementation(async () => mockResponse({ status: 500, jsonBody: { error: 'boom' } }));
    await expect(client.get('/api/v1/foo')).rejects.toThrow();
    expect(warn.mock.calls.some((c) => String(c[1]).includes('500'))).toBe(true);
  });
});
