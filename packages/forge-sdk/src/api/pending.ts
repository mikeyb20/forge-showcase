import { ServiceUnavailableError } from '../errors.ts';

/**
 * Fix-list items 18 and 26-28: a route whose data comes from an upstream (weather, rates,
 * GitHub, an RSS feed) never waits on it. While the server's background worker fetches,
 * the route answers 202 `{"pending": true, "retry_after_ms": 1000, "state"?: "fetching"}`
 * and the client asks again with the same request.
 */
export type Pending = { pending: true; retry_after_ms?: number; state?: string };

/** Default number of re-asks (about 5 s), after which the call gives up with a 503. */
export const PENDING_RETRIES = 5;

export function isPending(v: unknown): v is Pending {
  return typeof v === 'object' && v !== null && (v as { pending?: unknown }).pending === true;
}

/** Test hook: how the retry waits. */
export const pendingRetryTiming = {
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

/**
 * Sends `request` until the answer is not pending. Waits `retry_after_ms` between tries
 * (1 s by default, clamped to 100 ms..2 s). `onPending` sees each pending answer (its
 * `state` is a short word a UI can show). After `retries` re-asks: ServiceUnavailableError.
 */
export async function retryWhilePending<T>(
  request: () => Promise<T | Pending>,
  retries = PENDING_RETRIES,
  onPending?: (p: Pending) => void,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await request();
    if (!isPending(res)) return res;
    onPending?.(res);
    if (attempt >= retries) {
      throw new ServiceUnavailableError('Still fetching. Try again in a moment.');
    }
    const wait = typeof res.retry_after_ms === 'number' ? res.retry_after_ms : 1000;
    await pendingRetryTiming.sleep(Math.min(Math.max(wait, 100), 2000));
  }
}
