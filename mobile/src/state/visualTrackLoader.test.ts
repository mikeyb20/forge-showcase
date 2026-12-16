import { describe, expect, test, vi } from 'vitest';
import {
  NetworkError,
  NotFoundError,
  BadRequestError,
  ServiceUnavailableError,
  type VisualTrackResponse,
} from '@forge/sdk';
import {
  LruCache,
  VISUAL_RETRY_BUDGET_MS,
  classifyVisualError,
  decodeVisualResponse,
  loadVisualTrack,
  nextRetryDelay,
} from './visualTrackLoader.ts';

const PREPARING = () => new ServiceUnavailableError('Visual track is being prepared');
const UNAVAILABLE = () => new ServiceUnavailableError('Visualizer data unavailable');

function resp(over: Partial<VisualTrackResponse> = {}): VisualTrackResponse {
  // 2 frames × 2 bands = 4 bytes: [0, 255, 128, 64] → "AP+AQA=="
  return {
    file_id: 7,
    version: 1,
    fps: 20,
    bands: 2,
    frame_count: 2,
    duration_seconds: 0.1,
    frames: 'AP+AQA==',
    ...over,
  };
}

describe('LruCache', () => {
  test('evicts the least recently used entry past capacity', () => {
    const c = new LruCache<number, string>(2);
    c.set(1, 'a');
    c.set(2, 'b');
    expect(c.get(1)).toBe('a'); // 1 is now most recent
    c.set(3, 'c');
    expect(c.has(2)).toBe(false);
    expect(c.has(1)).toBe(true);
    expect(c.has(3)).toBe(true);
    expect(c.size).toBe(2);
  });
  test('stores null values (settled "unavailable") distinctly from missing', () => {
    const c = new LruCache<number, string | null>(5);
    c.set(1, null);
    expect(c.has(1)).toBe(true);
    expect(c.get(1)).toBeNull();
    expect(c.get(2)).toBeUndefined();
  });
  test('re-setting a key refreshes it', () => {
    const c = new LruCache<number, number>(2);
    c.set(1, 1);
    c.set(2, 2);
    c.set(1, 10);
    c.set(3, 3);
    expect(c.has(2)).toBe(false);
    expect(c.get(1)).toBe(10);
  });
});

describe('classifyVisualError', () => {
  test('tells the two 503s apart by message', () => {
    expect(classifyVisualError(PREPARING())).toBe('preparing');
    expect(classifyVisualError(UNAVAILABLE())).toBe('permanent');
  });
  test('404 and 400 are permanent; network blips are transient', () => {
    expect(classifyVisualError(new NotFoundError('nope'))).toBe('permanent');
    expect(classifyVisualError(new BadRequestError(400, 'not audio'))).toBe('permanent');
    expect(classifyVisualError(new NetworkError('offline'))).toBe('transient');
    expect(classifyVisualError(new Error('weird'))).toBe('permanent');
  });
});

describe('retry schedule', () => {
  test('1, 2, 4, 8 s then 8 s, stopping inside the ~30 s budget', async () => {
    // Driven through the real loader: the server keeps saying "being prepared".
    const sleeps: number[] = [];
    const res = await loadVisualTrack(
      7,
      { cancelled: false },
      {
        fetch: async () => {
          throw PREPARING();
        },
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );
    expect(res).toEqual({ kind: 'unavailable', cacheable: false });
    expect(sleeps).toEqual([1000, 2000, 4000, 8000, 8000]);
    expect(sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(VISUAL_RETRY_BUDGET_MS);
  });
  test('nextRetryDelay gives up when the budget would be exceeded', () => {
    expect(nextRetryDelay(0, 0)).toBe(1000);
    expect(nextRetryDelay(10, 0)).toBe(8000);
    expect(nextRetryDelay(5, 23_000)).toBeNull();
  });
});

describe('decodeVisualResponse', () => {
  test('decodes a valid body', () => {
    const t = decodeVisualResponse(resp());
    expect(t).not.toBeNull();
    expect(t!.bands).toBe(2);
    expect(Array.from(t!.data)).toEqual([0, 255, 128, 64]);
  });
  test('rejects malformed or unknown bodies', () => {
    expect(decodeVisualResponse(null)).toBeNull();
    expect(decodeVisualResponse('x')).toBeNull();
    expect(decodeVisualResponse({ ...resp(), frames: 42 })).toBeNull();
    expect(decodeVisualResponse(resp({ version: 2 }))).toBeNull();
    expect(decodeVisualResponse(resp({ bands: 1000 }))).toBeNull();
    expect(decodeVisualResponse(resp({ frame_count: 3 }))).toBeNull();
  });
});

describe('loadVisualTrack', () => {
  const noSleep = vi.fn(async () => {});

  test('returns the decoded track', async () => {
    const res = await loadVisualTrack(7, { cancelled: false }, { fetch: async () => resp() });
    expect(res.kind).toBe('ready');
  });

  test('retries while preparing, with backoff, then succeeds', async () => {
    const sleeps: number[] = [];
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(PREPARING())
      .mockRejectedValueOnce(PREPARING())
      .mockResolvedValueOnce(resp());
    const res = await loadVisualTrack(7, { cancelled: false }, {
      fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(res.kind).toBe('ready');
    expect(sleeps).toEqual([1000, 2000]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  test('gives up after the budget and marks the result not cacheable', async () => {
    const fetch = vi.fn().mockRejectedValue(PREPARING());
    const res = await loadVisualTrack(7, { cancelled: false }, { fetch, sleep: noSleep });
    expect(res).toEqual({ kind: 'unavailable', cacheable: false });
    expect(fetch).toHaveBeenCalledTimes(6); // first try + 5 retries
  });

  test.each([
    ['404', () => new NotFoundError('nope')],
    ['400', () => new BadRequestError(400, 'not audio')],
    ['503 unavailable', UNAVAILABLE],
  ])('%s stops at once, cacheable', async (_name, make) => {
    const fetch = vi.fn().mockRejectedValue(make());
    const res = await loadVisualTrack(7, { cancelled: false }, { fetch, sleep: noSleep });
    expect(res).toEqual({ kind: 'unavailable', cacheable: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('an undecodable body is unavailable, not retried', async () => {
    const fetch = vi.fn().mockResolvedValue(resp({ version: 99 }));
    const res = await loadVisualTrack(7, { cancelled: false }, { fetch, sleep: noSleep });
    expect(res).toEqual({ kind: 'unavailable', cacheable: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('cancelling during a backoff wait stops further requests', async () => {
    const token = { cancelled: false };
    const fetch = vi.fn().mockRejectedValue(PREPARING());
    const res = await loadVisualTrack(7, token, {
      fetch,
      sleep: async () => {
        token.cancelled = true;
      },
    });
    expect(res.kind).toBe('cancelled');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
