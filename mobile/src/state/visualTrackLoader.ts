import {
  decodeVisualTrack,
  SdkError,
  type VisualTrack,
  type VisualTrackResponse,
} from '@forge/sdk';

/**
 * Loading the precomputed spectrum behind the phone Forge Deck: a small LRU
 * cache, error classification and the retry/backoff schedule, all pure so they
 * test without React. `useVisualTrack` drives them.
 */

/** Tiny LRU: reads and writes refresh an entry; the oldest drops past `capacity`. */
export class LruCache<K, V> {
  private readonly map = new Map<K, V>();

  constructor(readonly capacity: number) {}

  has(key: K): boolean {
    return this.map.has(key);
  }

  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined;
    const v = this.map.get(key) as V;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value as K;
      this.map.delete(oldest);
    }
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}

/**
 * - `preparing`: 503 "Visual track is being prepared": the server is computing it, retry soon.
 * - `transient`: network blip or gateway error: retry on the same schedule.
 * - `permanent`: 404, 400 (not audio), 503 "Visualizer data unavailable", anything else.
 */
export type VisualErrorKind = 'preparing' | 'transient' | 'permanent';

export function classifyVisualError(err: unknown): VisualErrorKind {
  if (!(err instanceof SdkError)) return 'permanent';
  if (err.status === 503) return /being prepared/i.test(err.message) ? 'preparing' : 'permanent';
  if (err.status === 0 || err.status === 502 || err.status === 504) return 'transient';
  return 'permanent';
}

/** Waits between attempts: 1, 2, 4, 8 s, then 8 s again. */
export const VISUAL_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 8000];
/** Stop retrying once the waits would add up past this. */
export const VISUAL_RETRY_BUDGET_MS = 30_000;

/**
 * Delay before retry number `attempt` (0-based), or null when the next wait
 * would push the total waited past the budget.
 */
export function nextRetryDelay(attempt: number, waitedMs: number): number | null {
  const table = VISUAL_RETRY_DELAYS_MS;
  const delay = table[Math.min(Math.max(0, attempt), table.length - 1)]!;
  return waitedMs + delay > VISUAL_RETRY_BUDGET_MS ? null : delay;
}

export type VisualLoadResult =
  | { kind: 'ready'; track: VisualTrack }
  /** `cacheable` is false when we gave up on retries; a later visit should try again. */
  | { kind: 'unavailable'; cacheable: boolean }
  | { kind: 'cancelled' };

export interface CancelToken {
  cancelled: boolean;
}

export interface VisualLoadDeps {
  fetch: (fileId: number) => Promise<VisualTrackResponse>;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Decode an untrusted response body. `decodeVisualTrack` in @forge/sdk does the
 * full runtime shape and range check; this name is kept for the loader and tests.
 */
export function decodeVisualResponse(raw: unknown): VisualTrack | null {
  return decodeVisualTrack(raw);
}

/**
 * Fetch and decode one visual track, retrying while the server is still
 * preparing it. Checks `token` after every await so a track change stops it.
 */
export async function loadVisualTrack(
  fileId: number,
  token: CancelToken,
  deps: VisualLoadDeps,
): Promise<VisualLoadResult> {
  const sleep = deps.sleep ?? defaultSleep;
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    if (token.cancelled) return { kind: 'cancelled' };
    try {
      const raw = await deps.fetch(fileId);
      if (token.cancelled) return { kind: 'cancelled' };
      const track = decodeVisualResponse(raw);
      return track ? { kind: 'ready', track } : { kind: 'unavailable', cacheable: true };
    } catch (err) {
      if (token.cancelled) return { kind: 'cancelled' };
      const kind = classifyVisualError(err);
      if (kind === 'permanent') return { kind: 'unavailable', cacheable: true };
      const delay = nextRetryDelay(attempt, waited);
      if (delay === null) return { kind: 'unavailable', cacheable: false };
      await sleep(delay);
      waited += delay;
    }
  }
}
