import type { StorageAdapter } from '../adapters/StorageAdapter.ts';
import { STORAGE_KEY_REFRESH_TOKEN } from '../adapters/StorageAdapter.ts';
import { AuthError, NetworkError, isTransientError } from '../errors.ts';

export interface RefreshResult {
  accessToken: string;
  expiresAtMs: number;
  refreshToken?: string;
  /** Read-only token for URLs (<audio>/<img> ?token=). Absent from older servers. */
  mediaToken?: string;
}

/**
 * `ok`: new access token. `rejected`: the server refused the refresh token
 * (signed out for real). `unreachable`: offline, timed out or a transient
 * server error; the session may still be valid, so retry later.
 */
export type RefreshOutcome = 'ok' | 'rejected' | 'unreachable';

/**
 * Throw an `SdkError` from `errorFromStatus` for an HTTP failure so a 5xx is
 * told apart from a refused token. `signal` aborts when the refresh times out.
 */
export type RefreshFn = (refreshToken: string | null, signal?: AbortSignal) => Promise<RefreshResult>;

/** The part of the browser's Web Locks API (LockManager) the store uses. */
export interface RefreshLockManager {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
}

export interface AuthStoreOptions {
  storage: StorageAdapter;
  refreshFn: RefreshFn;
  nowMs?: () => number;
  nearExpiryBufferMs?: number;
  /** Give up on a refresh after this long and report `unreachable`. Default 15 s. */
  refreshTimeoutMs?: number;
  /**
   * Web: the refresh token is an HttpOnly cookie every tab shares, and each refresh
   * swaps it for a new one, so two tabs refreshing at once used to sign the loser
   * out (E1). In cookie mode tabs take turns through `locks` when the app passes
   * the browser's LockManager, and a refused refresh is tried once more after
   * `cookieRetryDelayMs` with the cookie the other tab just got. Leave off for the
   * phone (refresh token in the body).
   */
  cookieMode?: boolean;
  /** Cookie mode only: the browser's LockManager, so tabs share one refresh. */
  locks?: RefreshLockManager | null;
  /** Wait before the one retry of a refused cookie refresh. Default 1 s. */
  cookieRetryDelayMs?: number;
}

const DEFAULT_BUFFER_MS = 60_000;
const DEFAULT_REFRESH_TIMEOUT_MS = 15_000;
const DEFAULT_COOKIE_RETRY_DELAY_MS = 1_000;
/** Web Locks name shared by every tab of the same origin. */
export const REFRESH_LOCK_NAME = 'forge-auth-refresh';

type Attempt = { ok: true; result: RefreshResult } | { ok: false; error: unknown };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class AuthStore {
  private readonly storage: StorageAdapter;
  private readonly refreshFn: RefreshFn;
  private readonly now: () => number;
  private readonly bufferMs: number;
  private readonly refreshTimeoutMs: number;
  private readonly cookieMode: boolean;
  private readonly locks: RefreshLockManager | null;
  private readonly cookieRetryDelayMs: number;

  private accessToken: string | null = null;
  private expiresAtMs: number | null = null;
  private mediaToken: string | null = null;
  private refreshPromise: Promise<RefreshOutcome> | null = null;

  constructor(opts: AuthStoreOptions) {
    this.storage = opts.storage;
    this.refreshFn = opts.refreshFn;
    this.now = opts.nowMs ?? (() => Date.now());
    this.bufferMs = opts.nearExpiryBufferMs ?? DEFAULT_BUFFER_MS;
    this.refreshTimeoutMs = opts.refreshTimeoutMs ?? DEFAULT_REFRESH_TIMEOUT_MS;
    this.cookieMode = opts.cookieMode ?? false;
    this.locks = this.cookieMode ? (opts.locks ?? null) : null;
    this.cookieRetryDelayMs = opts.cookieRetryDelayMs ?? DEFAULT_COOKIE_RETRY_DELAY_MS;
  }

  /** `mediaToken` undefined keeps the current one; null clears it. */
  setAccessToken(token: string, expiresAtMs: number, mediaToken?: string | null): void {
    this.accessToken = token;
    this.expiresAtMs = expiresAtMs;
    if (mediaToken !== undefined) this.mediaToken = mediaToken;
  }

  /** The URL-only media token, or null when the server sent none. */
  getMediaToken(): string | null {
    return this.mediaToken;
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  clearAccessToken(): void {
    this.accessToken = null;
    this.expiresAtMs = null;
    this.mediaToken = null;
  }

  getRefreshToken(): string | null {
    return this.storage.getSecure(STORAGE_KEY_REFRESH_TOKEN);
  }

  setRefreshToken(token: string): void {
    this.storage.setSecure(STORAGE_KEY_REFRESH_TOKEN, token);
  }

  clearRefreshToken(): void {
    this.storage.removeSecure(STORAGE_KEY_REFRESH_TOKEN);
  }

  isNearExpiry(): boolean {
    if (this.expiresAtMs === null) return false;
    return this.expiresAtMs - this.now() <= this.bufferMs;
  }

  async ensureFreshToken(): Promise<string | null> {
    if (this.accessToken && !this.isNearExpiry()) return this.accessToken;
    const ok = await this.forceRefresh();
    return ok ? this.accessToken : null;
  }

  async forceRefresh(): Promise<boolean> {
    return (await this.refresh()) === 'ok';
  }

  /** Refresh the access token; concurrent calls share one request. */
  async refresh(): Promise<RefreshOutcome> {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = this.doRefresh();
    try {
      return await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
    }
  }

  private async doRefresh(): Promise<RefreshOutcome> {
    if (!this.cookieMode) return this.settle(await this.attempt());
    const run = async (): Promise<RefreshOutcome> => {
      let r = await this.attempt();
      // Another tab may have swapped the shared cookie under us (E1): it now holds
      // the new token, so one more try after a moment succeeds. A real sign-out is
      // refused again and ends as `rejected`.
      if (!r.ok && r.error instanceof AuthError) {
        await sleep(this.cookieRetryDelayMs);
        r = await this.attempt();
      }
      return this.settle(r);
    };
    return this.locks ? this.locks.request(REFRESH_LOCK_NAME, run) : run();
  }

  /** One refresh request, bounded by the timeout. */
  private async attempt(): Promise<Attempt> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new NetworkError('Session refresh timed out'));
      }, this.refreshTimeoutMs);
    });
    try {
      // Race as well as abort: a refreshFn that ignores the signal still ends.
      const result = await Promise.race([
        this.refreshFn(this.getRefreshToken(), controller.signal),
        timeout,
      ]);
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error };
    } finally {
      clearTimeout(timer);
    }
  }

  private settle(r: Attempt): RefreshOutcome {
    if (r.ok) {
      this.accessToken = r.result.accessToken;
      this.expiresAtMs = r.result.expiresAtMs;
      this.mediaToken = r.result.mediaToken ?? null;
      if (r.result.refreshToken !== undefined) {
        this.setRefreshToken(r.result.refreshToken);
      }
      return 'ok';
    }
    // Unreachable: keep the tokens; the session may still be good.
    if (isTransientError(r.error)) return 'unreachable';
    this.accessToken = null;
    this.expiresAtMs = null;
    this.mediaToken = null;
    return 'rejected';
  }
}
