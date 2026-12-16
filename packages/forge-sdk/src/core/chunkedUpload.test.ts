import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiClient } from '../api/client.ts';
import { AuthStore } from '../auth/AuthStore.ts';
import type { StorageAdapter } from '../adapters/StorageAdapter.ts';
import { configureSdk, __resetSdkForTests } from '../configure.ts';
import {
  ChunkUploadError,
  runChunkedUpload,
  type ChunkSource,
  type RunChunkedUploadOptions,
} from './chunkedUpload.ts';
import { AuthError, BadGatewayError, BadRequestError } from '../errors.ts';
import type { FileRecord, UploadStatusResponse } from '../types/file.ts';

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

class MemoryChunkSource implements ChunkSource {
  constructor(private readonly bytes: Uint8Array) {}
  get size(): number { return this.bytes.length; }
  async readChunk(offset: number, length: number): Promise<Uint8Array> {
    return this.bytes.slice(offset, offset + length);
  }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function emptyResponse(status: number): Response {
  return new Response(null, { status });
}

function sampleFileRecord(): FileRecord {
  return {
    id: 99,
    owner_id: 1,
    folder_id: null,
    filename: 'blob.bin',
    mime_type: 'application/octet-stream',
    size_bytes: 150,
    parent_version_id: null,
    created_at: '2026-04-20T00:00:00Z',
  };
}

function sampleStatus(partial: Partial<UploadStatusResponse> = {}): UploadStatusResponse {
  return {
    upload_id: 'u1',
    filename: 'blob.bin',
    status: 'active',
    total_size: 250,
    chunk_size: 100,
    total_chunks: 3,
    received_chunks: [],
    created_at: '2026-04-20T00:00:00Z',
    expires_at: '2026-04-21T00:00:00Z',
    ...partial,
  };
}

interface MockCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function recordCall(input: RequestInfo | URL, init?: RequestInit): MockCall {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url;
  const method = init?.method ?? 'GET';
  const headers: Record<string, string> = {};
  if (init?.headers) {
    const h = init.headers as Record<string, string>;
    for (const k of Object.keys(h)) headers[k] = h[k] as string;
  }
  return { url, method, headers, body: init?.body };
}

function makeClient(fetchFn: ReturnType<typeof vi.fn>): ApiClient {
  const refreshFn = vi.fn(async () => ({ accessToken: 'refreshed', expiresAtMs: Date.now() + 900_000 }));
  const authStore = new AuthStore({
    storage: new MockStorage(),
    refreshFn,
  });
  authStore.setAccessToken('test-token', Date.now() + 900_000);
  const client = new ApiClient({
    baseUrl: '',
    credentialsMode: 'include',
    authStore,
    fetchFn: fetchFn as unknown as typeof fetch,
  });
  configureSdk({
    baseUrl: '',
    credentialsMode: 'include',
    authStore,
    fetchFn: fetchFn as unknown as typeof fetch,
  });
  return client;
}

function defaultResponder(calls: MockCall[], overrides: Partial<{
  initStatus: number;
  initBody: unknown;
  chunkStatuses: (number | 'throw')[];
  statusBody: UploadStatusResponse;
  completeBody: FileRecord;
  completeStatus: number;
}> = {}) {
  let chunkIndex = 0;
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const call = recordCall(input, init);
    calls.push(call);
    if (call.url.endsWith('/api/v1/files/upload/init')) {
      return jsonResponse(overrides.initStatus ?? 201, overrides.initBody ?? {
        upload_id: 'u1', chunk_size: 100, total_chunks: 3,
      });
    }
    if (call.url.includes('/chunk')) {
      const nextStatus = overrides.chunkStatuses?.[chunkIndex] ?? 200;
      chunkIndex++;
      if (nextStatus === 'throw') {
        throw new TypeError('Failed to fetch');
      }
      return emptyResponse(nextStatus);
    }
    if (call.url.includes('/status')) {
      return jsonResponse(200, overrides.statusBody ?? sampleStatus());
    }
    if (call.url.includes('/complete')) {
      return jsonResponse(overrides.completeStatus ?? 201, overrides.completeBody ?? sampleFileRecord());
    }
    throw new Error('unexpected url: ' + call.url);
  });
}

function fastRetryOpts(
  source: ChunkSource,
  client: ApiClient,
  extra: Partial<RunChunkedUploadOptions> = {},
): RunChunkedUploadOptions {
  return {
    source,
    filename: 'blob.bin',
    client,
    retryBaseMs: 1,
    retryAttempts: 3,
    ...extra,
  };
}

beforeEach(() => {
  __resetSdkForTests();
});

afterEach(() => {
  __resetSdkForTests();
});

describe('runChunkedUpload happy paths', () => {
  test('single chunk: init → 1 chunk POST → complete; onProgress(total,total)', async () => {
    const calls: MockCall[] = [];
    const fetchFn = defaultResponder(calls, {
      initBody: { upload_id: 'u1', chunk_size: 100, total_chunks: 1 },
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(100));
    const progress: [number, number][] = [];

    const result = await runChunkedUpload(fastRetryOpts(source, client, {
      onProgress: (l, t) => progress.push([l, t]),
    }));

    expect(result.id).toBe(99);
    const urls = calls.map(c => `${c.method} ${c.url}`);
    expect(urls).toContain('POST /api/v1/files/upload/init');
    expect(urls.filter(u => u.includes('/chunk')).length).toBe(1);
    expect(urls).toContain('POST /api/v1/files/upload/u1/complete');
    expect(progress[progress.length - 1]).toEqual([100, 100]);
  });

  test('multi chunk: 3 posts with X-Chunk-Index 0/1/2; last chunk short', async () => {
    const calls: MockCall[] = [];
    const fetchFn = defaultResponder(calls);
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(250));
    const progress: [number, number][] = [];

    await runChunkedUpload(fastRetryOpts(source, client, {
      onProgress: (l, t) => progress.push([l, t]),
    }));

    const chunkCalls = calls.filter(c => c.url.includes('/chunk'));
    expect(chunkCalls.length).toBe(3);
    expect(chunkCalls[0]!.headers['X-Chunk-Index']).toBe('0');
    expect(chunkCalls[1]!.headers['X-Chunk-Index']).toBe('1');
    expect(chunkCalls[2]!.headers['X-Chunk-Index']).toBe('2');
    // onProgress ticks: initial 0, then after each of 3 chunks = 4 entries total
    expect(progress.length).toBeGreaterThanOrEqual(3);
    expect(progress[progress.length - 1]).toEqual([250, 250]);
  });
});

describe('runChunkedUpload abort', () => {
  test('pre-aborted signal: throws AbortError; fetch untouched', async () => {
    const calls: MockCall[] = [];
    const fetchFn = defaultResponder(calls);
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(100));
    const ac = new AbortController();
    ac.abort();

    await expect(runChunkedUpload(fastRetryOpts(source, client, { signal: ac.signal })))
      .rejects.toThrow();
    expect(calls.length).toBe(0);
  });

  test('abort mid-chunks: throws; no /complete', async () => {
    const calls: MockCall[] = [];
    const ac = new AbortController();
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const call = recordCall(input, init);
      calls.push(call);
      if (call.url.endsWith('/upload/init')) {
        return jsonResponse(201, { upload_id: 'u1', chunk_size: 100, total_chunks: 3 });
      }
      if (call.url.includes('/chunk')) {
        // After the first chunk succeeds, abort
        if (calls.filter(c => c.url.includes('/chunk')).length === 1) {
          queueMicrotask(() => ac.abort());
        }
        return emptyResponse(200);
      }
      throw new Error('unexpected url: ' + call.url);
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(250));

    await expect(runChunkedUpload(fastRetryOpts(source, client, { signal: ac.signal })))
      .rejects.toThrow();

    expect(calls.some(c => c.url.includes('/complete'))).toBe(false);
  });
});

describe('runChunkedUpload retry policy', () => {
  test('503 then 200 on chunk: 2 POSTs, upload succeeds', async () => {
    const calls: MockCall[] = [];
    const fetchFn = defaultResponder(calls, {
      initBody: { upload_id: 'u1', chunk_size: 100, total_chunks: 1 },
      chunkStatuses: [503, 200],
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(100));

    const result = await runChunkedUpload(fastRetryOpts(source, client));

    expect(result.id).toBe(99);
    const chunkCalls = calls.filter(c => c.url.includes('/chunk'));
    expect(chunkCalls.length).toBe(2);
  });

  test('3× 502: throws ChunkUploadError with BadGatewayError cause', async () => {
    const calls: MockCall[] = [];
    const fetchFn = defaultResponder(calls, {
      initBody: { upload_id: 'u1', chunk_size: 100, total_chunks: 1 },
      chunkStatuses: [502, 502, 502],
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(100));

    const err = await runChunkedUpload(fastRetryOpts(source, client)).catch(e => e);
    expect(err).toBeInstanceOf(ChunkUploadError);
    expect((err as ChunkUploadError).uploadId).toBe('u1');
    expect((err as ChunkUploadError).chunkIndex).toBe(0);
    expect((err as ChunkUploadError).cause).toBeInstanceOf(BadGatewayError);
    const chunkCalls = calls.filter(c => c.url.includes('/chunk'));
    expect(chunkCalls.length).toBe(3);
    expect(calls.some(c => c.url.includes('/complete'))).toBe(false);
  });

  test('400 is fatal: throws ChunkUploadError immediately, no retry', async () => {
    const calls: MockCall[] = [];
    const fetchFn = defaultResponder(calls, {
      initBody: { upload_id: 'u1', chunk_size: 100, total_chunks: 1 },
      chunkStatuses: [400, 200],
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(100));

    await expect(runChunkedUpload(fastRetryOpts(source, client)))
      .rejects.toBeInstanceOf(ChunkUploadError);
    const chunkCalls = calls.filter(c => c.url.includes('/chunk'));
    expect(chunkCalls.length).toBe(1); // no retry
  });
});

describe('runChunkedUpload network loss semantics', () => {
  test('network loss + waitForReconnect + /status says not delivered: retries successfully', async () => {
    const calls: MockCall[] = [];
    let chunkCallCount = 0;
    let reconnected = false;
    const waitForReconnect = vi.fn(async () => { reconnected = true; });
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const call = recordCall(input, init);
      calls.push(call);
      if (call.url.endsWith('/upload/init')) {
        return jsonResponse(201, { upload_id: 'u1', chunk_size: 100, total_chunks: 1 });
      }
      if (call.url.includes('/chunk')) {
        chunkCallCount++;
        if (chunkCallCount === 1) throw new TypeError('Failed to fetch');
        return emptyResponse(200);
      }
      if (call.url.includes('/status')) {
        return jsonResponse(200, sampleStatus({
          received_chunks: reconnected ? [] : [],
          total_chunks: 1,
          chunk_size: 100,
        }));
      }
      if (call.url.includes('/complete')) {
        return jsonResponse(201, sampleFileRecord());
      }
      throw new Error('unexpected url: ' + call.url);
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(100));

    const result = await runChunkedUpload(fastRetryOpts(source, client, { waitForReconnect }));

    expect(result.id).toBe(99);
    expect(waitForReconnect).toHaveBeenCalledOnce();
    expect(chunkCallCount).toBe(2);
  });

  test('network loss + /status says chunk already delivered: skip, continue', async () => {
    const calls: MockCall[] = [];
    let chunkCallCount = 0;
    const waitForReconnect = vi.fn(async () => {});
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const call = recordCall(input, init);
      calls.push(call);
      if (call.url.endsWith('/upload/init')) {
        return jsonResponse(201, { upload_id: 'u1', chunk_size: 100, total_chunks: 2 });
      }
      if (call.url.includes('/chunk')) {
        chunkCallCount++;
        if (chunkCallCount === 1) throw new TypeError('Failed to fetch');
        return emptyResponse(200);
      }
      if (call.url.includes('/status')) {
        return jsonResponse(200, sampleStatus({
          received_chunks: [0],
          total_chunks: 2,
          chunk_size: 100,
        }));
      }
      if (call.url.includes('/complete')) {
        return jsonResponse(201, sampleFileRecord());
      }
      throw new Error('unexpected url: ' + call.url);
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(200));

    const result = await runChunkedUpload(fastRetryOpts(source, client, { waitForReconnect }));

    expect(result.id).toBe(99);
    // Attempt 1 on chunk 0 fails (1), status says already there, move to chunk 1 (2nd fetch). Total 2.
    expect(chunkCallCount).toBe(2);
  });

  test('network loss + no waitForReconnect: throws ChunkUploadError immediately', async () => {
    const calls: MockCall[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const call = recordCall(input, init);
      calls.push(call);
      if (call.url.endsWith('/upload/init')) {
        return jsonResponse(201, { upload_id: 'u1', chunk_size: 100, total_chunks: 1 });
      }
      if (call.url.includes('/chunk')) {
        throw new TypeError('Failed to fetch');
      }
      throw new Error('unexpected url: ' + call.url);
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(100));

    await expect(runChunkedUpload(fastRetryOpts(source, client)))
      .rejects.toBeInstanceOf(ChunkUploadError);
  });
});

describe('runChunkedUpload resume + boundaries', () => {
  test('resumeFromUploadId: skips /init, uploads only missing chunks', async () => {
    const calls: MockCall[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const call = recordCall(input, init);
      calls.push(call);
      if (call.url.includes('/status')) {
        return jsonResponse(200, sampleStatus({
          upload_id: 'u1', chunk_size: 100, total_chunks: 3, received_chunks: [0, 1],
        }));
      }
      if (call.url.includes('/chunk')) {
        return emptyResponse(200);
      }
      if (call.url.includes('/complete')) {
        return jsonResponse(201, sampleFileRecord());
      }
      if (call.url.endsWith('/upload/init')) {
        throw new Error('init should not be called on resume');
      }
      throw new Error('unexpected url: ' + call.url);
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(250));
    const progress: [number, number][] = [];

    const result = await runChunkedUpload(fastRetryOpts(source, client, {
      resumeFromUploadId: 'u1',
      onProgress: (l, t) => progress.push([l, t]),
    }));

    expect(result.id).toBe(99);
    expect(calls.some(c => c.url.endsWith('/upload/init'))).toBe(false);
    const chunkCalls = calls.filter(c => c.url.includes('/chunk'));
    expect(chunkCalls.length).toBe(1);
    expect(chunkCalls[0]!.headers['X-Chunk-Index']).toBe('2');
    // initial progress tick already reflects received
    expect(progress[0]![0]).toBeGreaterThan(0);
  });

  test('zero-size source rejected with BadRequestError; no /init called', async () => {
    const calls: MockCall[] = [];
    const fetchFn = defaultResponder(calls);
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(0));

    await expect(runChunkedUpload(fastRetryOpts(source, client)))
      .rejects.toBeInstanceOf(BadRequestError);
    expect(calls.length).toBe(0);
  });

  test('last chunk shorter than chunk_size: size=150, chunk_size=100 → chunks 0 (100B) + 1 (50B)', async () => {
    const calls: MockCall[] = [];
    const fetchFn = defaultResponder(calls, {
      initBody: { upload_id: 'u1', chunk_size: 100, total_chunks: 2 },
    });
    const client = makeClient(fetchFn);
    const source = new MemoryChunkSource(new Uint8Array(150));

    const result = await runChunkedUpload(fastRetryOpts(source, client));

    expect(result.id).toBe(99);
    const chunkCalls = calls.filter(c => c.url.includes('/chunk'));
    expect(chunkCalls.length).toBe(2);
    const body0 = chunkCalls[0]!.body as Uint8Array;
    const body1 = chunkCalls[1]!.body as Uint8Array;
    expect(body0.length).toBe(100);
    expect(body1.length).toBe(50);
  });
});

describe('runChunkedUpload auth', () => {
  test('chunk 401 + refresh returns null → ChunkUploadError with AuthError cause; no retry loop', async () => {
    const calls: MockCall[] = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const call = recordCall(input, init);
      calls.push(call);
      if (call.url.endsWith('/upload/init')) {
        return jsonResponse(201, { upload_id: 'u1', chunk_size: 100, total_chunks: 1 });
      }
      if (call.url.includes('/chunk')) {
        return emptyResponse(401);
      }
      throw new Error('unexpected url: ' + call.url);
    });
    // Override the client with a refreshFn that returns a non-string access token so refresh fails.
    const refreshFn = vi.fn(async () => { throw new Error('refresh failed'); });
    const authStore = new AuthStore({ storage: new MockStorage(), refreshFn });
    authStore.setAccessToken('t', Date.now() + 900_000);
    const client = new ApiClient({
      baseUrl: '',
      credentialsMode: 'include',
      authStore,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    configureSdk({
      baseUrl: '',
      credentialsMode: 'include',
      authStore,
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    const source = new MemoryChunkSource(new Uint8Array(100));

    const err = await runChunkedUpload(fastRetryOpts(source, client)).catch(e => e);
    expect(err).toBeInstanceOf(ChunkUploadError);
    expect((err as ChunkUploadError).cause).toBeInstanceOf(AuthError);
    // Exactly one chunk POST attempted; refresh failed → fatal, no retry.
    const chunkCalls = calls.filter(c => c.url.includes('/chunk'));
    expect(chunkCalls.length).toBe(1);
  });
});
