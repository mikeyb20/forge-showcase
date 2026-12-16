import { logger } from '../util/logger.ts';
import { AuthStore, type RefreshOutcome } from '../auth/AuthStore.ts';
import type { UploadAdapter } from '../adapters/UploadAdapter.ts';
import type { DownloadAdapter } from '../adapters/DownloadAdapter.ts';
import {
  SdkError,
  AuthError,
  NetworkError,
  errorFromStatus,
} from '../errors.ts';

// Re-export for backward compatibility while consumers migrate.
// Callers should catch `SdkError` (or a specific subclass) going forward.
export { SdkError as ApiError } from '../errors.ts';

type AuthFailureCallback = () => void;

/**
 * A single uploadable file. On web this is a `File`; on React Native it's a
 * `{ uri, name, type }` descriptor (the standard Expo multipart shape). Both are
 * valid `FormData` parts at runtime — RN's `fetch` serializes the descriptor by
 * reading the file at `uri`.
 */
export type UploadFileInput = File | { uri: string; name: string; type: string };

const DEFAULT_ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export interface ApiClientOptions {
  baseUrl: string;
  credentialsMode: 'include' | 'same-origin' | 'omit';
  authStore: AuthStore;
  uploadAdapter?: UploadAdapter;
  downloadAdapter?: DownloadAdapter;
  fetchFn?: typeof fetch;
  onAuthFailure?: AuthFailureCallback;
  /**
   * JSON and text requests fail with a NetworkError if no response arrives in
   * this long. Default 15 s. Uploads and downloads are not limited.
   */
  requestTimeoutMs?: number;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly credentialsMode: 'include' | 'same-origin' | 'omit';
  private readonly authStore: AuthStore;
  private readonly uploadAdapter?: UploadAdapter;
  private readonly downloadAdapter?: DownloadAdapter;
  private readonly fetchFn: typeof fetch;
  private onAuthFailure: AuthFailureCallback | null;
  private readonly requestTimeoutMs: number;

  constructor(opts: ApiClientOptions) {
    this.baseUrl = opts.baseUrl;
    this.credentialsMode = opts.credentialsMode;
    this.authStore = opts.authStore;
    if (opts.uploadAdapter) this.uploadAdapter = opts.uploadAdapter;
    if (opts.downloadAdapter) this.downloadAdapter = opts.downloadAdapter;
    this.fetchFn = opts.fetchFn ?? ((...args) => fetch(...args));
    this.onAuthFailure = opts.onAuthFailure ?? null;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  /** `mediaToken`: the URL-only token from login/refresh (see getUrlToken). */
  setAccessToken(token: string, expiresAtMs?: number, mediaToken?: string | null): void {
    const exp = expiresAtMs ?? Date.now() + DEFAULT_ACCESS_TOKEN_TTL_MS;
    this.authStore.setAccessToken(token, exp, mediaToken);
  }

  setRefreshToken(token: string): void {
    this.authStore.setRefreshToken(token);
  }

  clearAccessToken(): void {
    this.authStore.clearAccessToken();
  }

  /** The saved refresh token (phone SecureStore; null on web, where it's an HttpOnly cookie). */
  getRefreshToken(): string | null {
    return this.authStore.getRefreshToken();
  }

  /** Forget the saved refresh token, so a restart can't sign back in (P6). */
  clearRefreshToken(): void {
    this.authStore.clearRefreshToken();
  }

  getAccessToken(): string | null {
    return this.authStore.getAccessToken();
  }

  /**
   * The token to put in a URL (?token= on media, image and download links). The
   * read-only media token when the server issued one, so the login token never sits
   * in a URL or a proxy log; the access token only against servers from before it.
   */
  getUrlToken(): string | null {
    return this.authStore.getMediaToken() ?? this.authStore.getAccessToken();
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  setOnAuthFailure(cb: AuthFailureCallback): void {
    this.onAuthFailure = cb;
  }

  refreshAccessToken(): Promise<boolean> {
    return this.authStore.forceRefresh();
  }

  /** Like refreshAccessToken, but tells a refused session from an unreachable server. */
  refreshSession(): Promise<RefreshOutcome> {
    return this.authStore.refresh();
  }

  /**
   * After a 401: refresh, or throw. A refused refresh signs out (onAuthFailure,
   * AuthError); an unreachable server throws NetworkError and keeps the session.
   */
  private async recoverFrom401(): Promise<void> {
    const outcome = await this.authStore.refresh();
    if (outcome === 'ok') return;
    if (outcome === 'unreachable') {
      throw new NetworkError('Could not reach the server to refresh the session');
    }
    this.onAuthFailure?.();
    throw new AuthError('Unauthorized');
  }

  /** fetch with the request timeout; failures to get a response become NetworkError. */
  private async timedFetch(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.requestTimeoutMs);
    try {
      return await this.fetchFn(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (timedOut) throw new NetworkError('Request timed out');
      const msg = err instanceof Error ? err.message : 'network error';
      throw new NetworkError(msg);
    } finally {
      clearTimeout(timer);
    }
  }

  ensureFreshToken(): Promise<string | null> {
    return this.authStore.ensureFreshToken();
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = this.baseUrl + path;
    const isAuthPath = path.startsWith('/api/v1/auth/');

    if (!isAuthPath) {
      await this.authStore.ensureFreshToken();
    }

    const res = await this.fetchJson(method, url, body);
    if (res.status === 401 && !isAuthPath) {
      await this.recoverFrom401();
      const retry = await this.fetchJson(method, url, body);
      return this.handleResponse<T>(retry);
    }
    return this.handleResponse<T>(res);
  }

  private async fetchJson(method: string, url: string, body?: unknown): Promise<Response> {
    logger.debug('api', `${method} ${url}`);
    const headers: Record<string, string> = {};
    const token = this.authStore.getAccessToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return this.timedFetch(url, {
      method,
      headers,
      credentials: this.credentialsMode,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  private async handleResponse<T>(response: Response): Promise<T> {
    if (!response.ok) {
      let message = `Request failed: ${response.status}`;
      let errorCode: string | undefined;
      try {
        const data = await response.json();
        if (data.error) message = data.error;
        if (data.error_code) errorCode = data.error_code;
      } catch {
        // use default
      }
      // 503 is "not ready yet" (e.g. a visual track being prepared); callers retry it, so it
      // isn't worth a warning on every poll (P4).
      if (response.status === 503) logger.debug('api', `API not ready: 503 ${message}`);
      else logger.warn('api', `API error: ${response.status} ${message}`);
      throw errorFromStatus(response.status, message, errorCode);
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }

  get<T>(path: string): Promise<T> { return this.request<T>('GET', path); }
  post<T>(path: string, body?: unknown): Promise<T> { return this.request<T>('POST', path, body); }
  put<T>(path: string, body?: unknown): Promise<T> { return this.request<T>('PUT', path, body); }
  del<T>(path: string, body?: unknown): Promise<T> { return this.request<T>('DELETE', path, body); }
  patch<T>(path: string, body?: unknown): Promise<T> { return this.request<T>('PATCH', path, body); }

  async uploadFile<T>(
    path: string,
    fileOrFormData: UploadFileInput | FormData,
    fieldName = 'file',
  ): Promise<T> {
    let formData: FormData;
    if (fileOrFormData instanceof FormData) {
      formData = fileOrFormData;
      logger.debug('api', `Upload: FormData to ${path}`);
    } else {
      formData = new FormData();
      // RN passes { uri, name, type }; web passes a File. Both are valid multipart
      // parts at runtime; cast once because lib.dom's append() only allows Blob.
      formData.append(fieldName, fileOrFormData as unknown as Blob);
      const size = 'size' in fileOrFormData ? `${fileOrFormData.size} bytes` : 'rn-uri';
      logger.debug('api', `Upload: ${fileOrFormData.name} (${size})`);
    }

    const url = this.baseUrl + path;
    const isAuthPath = path.startsWith('/api/v1/auth/');
    if (!isAuthPath) {
      await this.authStore.ensureFreshToken();
    }

    const doUpload = async (): Promise<Response> => {
      const headers: Record<string, string> = {};
      const token = this.authStore.getAccessToken();
      if (token) headers['Authorization'] = `Bearer ${token}`;
      return this.fetchFn(url, {
        method: 'POST',
        headers,
        credentials: this.credentialsMode,
        body: formData,
      });
    };

    const res = await doUpload();
    if (res.status === 401 && !isAuthPath) {
      await this.recoverFrom401();
      const retry = await doUpload();
      return this.handleResponse<T>(retry);
    }
    return this.handleResponse<T>(res);
  }

  async uploadFileWithProgress<T>(
    path: string,
    formData: FormData,
    onProgress?: (loaded: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!this.uploadAdapter) {
      throw new SdkError(0, 'No UploadAdapter configured');
    }
    const url = this.baseUrl + path;
    const isAuthPath = path.startsWith('/api/v1/auth/');
    if (!isAuthPath) {
      await this.authStore.ensureFreshToken();
    }

    const buildHeaders = (): Record<string, string> => {
      const h: Record<string, string> = {};
      const tok = this.authStore.getAccessToken();
      if (tok) h['Authorization'] = `Bearer ${tok}`;
      return h;
    };

    const progressCb = onProgress ? (p: { loaded: number; total: number }) => onProgress(p.loaded, p.total) : undefined;
    const uploadOnce = async () => this.uploadAdapter!.upload({
      url,
      formData,
      headers: buildHeaders(),
      credentialsMode: this.credentialsMode,
      ...(progressCb ? { onProgress: progressCb } : {}),
      ...(signal ? { signal } : {}),
    });

    let result = await uploadOnce();
    if (result.status === 401 && !isAuthPath) {
      await this.recoverFrom401();
      result = await uploadOnce();
    }

    if (result.status >= 200 && result.status < 300) {
      return JSON.parse(result.body) as T;
    }
    let message = 'Upload failed';
    let errorCode: string | undefined;
    try {
      const parsed = JSON.parse(result.body);
      if (parsed.error) message = parsed.error;
      if (parsed.error_code) errorCode = parsed.error_code;
    } catch {
      // use default
    }
    throw errorFromStatus(result.status, message, errorCode);
  }

  async uploadChunkBinary(
    path: string,
    body: Blob | Uint8Array | ArrayBuffer,
    headers: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<void> {
    const url = this.baseUrl + path;
    const isAuthPath = path.startsWith('/api/v1/auth/');
    if (!isAuthPath) {
      await this.authStore.ensureFreshToken();
    }

    const doFetch = async (): Promise<Response> => {
      const reqHeaders: Record<string, string> = { ...headers };
      const token = this.authStore.getAccessToken();
      if (token) reqHeaders['Authorization'] = `Bearer ${token}`;
      return this.fetchFn(url, {
        method: 'POST',
        headers: reqHeaders,
        credentials: this.credentialsMode,
        body: body as BodyInit,
        ...(signal !== undefined ? { signal } : {}),
      });
    };

    let res: Response;
    try {
      res = await doFetch();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      const msg = err instanceof Error ? err.message : 'network error';
      throw new NetworkError(msg);
    }

    if (res.status === 401 && !isAuthPath) {
      await this.recoverFrom401();
      try {
        res = await doFetch();
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') throw err;
        const msg = err instanceof Error ? err.message : 'network error';
        throw new NetworkError(msg);
      }
    }

    if (res.status >= 200 && res.status < 300) return;

    let message = `Chunk upload failed: ${res.status}`;
    let errorCode: string | undefined;
    try {
      const data = await res.json();
      if (data.error) message = data.error;
      if (data.error_code) errorCode = data.error_code;
    } catch {
      // use default
    }
    logger.warn('api', `chunk upload error: ${res.status} ${message}`);
    throw errorFromStatus(res.status, message, errorCode);
  }

  async getBlob(
    path: string,
    opts?: { fileName?: string; disposition?: 'save' | 'share' },
  ): Promise<{ blob: Blob; filename?: string }> {
    if (!this.downloadAdapter) {
      throw new SdkError(0, 'No DownloadAdapter configured');
    }
    const url = this.baseUrl + path;
    const isAuthPath = path.startsWith('/api/v1/auth/');
    if (!isAuthPath) {
      await this.authStore.ensureFreshToken();
    }

    const buildHeaders = (): Record<string, string> => {
      const h: Record<string, string> = {};
      const tok = this.authStore.getAccessToken();
      if (tok) h['Authorization'] = `Bearer ${tok}`;
      return h;
    };

    const downloadOnce = () => this.downloadAdapter!.download({
      url,
      headers: buildHeaders(),
      credentialsMode: this.credentialsMode,
      fileName: opts?.fileName,
      disposition: opts?.disposition,
    });

    let r = await downloadOnce();
    if (r.status === 401 && !isAuthPath) {
      await this.recoverFrom401();
      r = await downloadOnce();
    }
    if (r.status < 200 || r.status >= 300) {
      throw errorFromStatus(r.status, 'Download failed');
    }
    const out: { blob: Blob; filename?: string } = { blob: r.blob as Blob };
    if (r.filename !== undefined) out.filename = r.filename;
    return out;
  }

  /** GET a resource as plain text (authenticated). Used by inline text preview. */
  async getText(path: string): Promise<string> {
    const url = this.baseUrl + path;
    const isAuthPath = path.startsWith('/api/v1/auth/');
    if (!isAuthPath) {
      await this.authStore.ensureFreshToken();
    }
    const doFetch = (): Promise<Response> => {
      const headers: Record<string, string> = {};
      const tok = this.authStore.getAccessToken();
      if (tok) headers['Authorization'] = `Bearer ${tok}`;
      return this.timedFetch(url, {
        method: 'GET',
        headers,
        credentials: this.credentialsMode,
      });
    };
    let res = await doFetch();
    if (res.status === 401 && !isAuthPath) {
      await this.recoverFrom401();
      res = await doFetch();
    }
    if (res.status < 200 || res.status >= 300) {
      throw errorFromStatus(res.status, 'Request failed');
    }
    return res.text();
  }
}

