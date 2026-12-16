import type { ApiClient } from '../api/client.ts';
import { filesApi } from '../api/files.ts';
import type { FileRecord } from '../types/file.ts';
import {
  AuthError,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NetworkError,
  NotFoundError,
  SdkError,
} from '../errors.ts';
import { logger } from '../util/logger.ts';

export interface ChunkSource {
  readonly size: number;
  readChunk(offset: number, length: number): Promise<Blob | Uint8Array>;
}

/**
 * Files at or above this size go through the chunked endpoints (5 MB chunks, resumable);
 * smaller ones use the single-shot POST /api/v1/files/upload, whose body cap is 50 MB.
 */
export const CHUNKED_UPLOAD_THRESHOLD_BYTES = 10 * 1024 * 1024;

/** A ChunkSource over a browser Blob or File (slices are lazy; nothing is read up front). */
export function blobChunkSource(blob: Blob): ChunkSource {
  return {
    size: blob.size,
    readChunk: (offset: number, length: number) =>
      Promise.resolve(blob.slice(offset, offset + length)),
  };
}

export interface RunChunkedUploadOptions {
  source: ChunkSource;
  filename: string;
  mimeType?: string;
  folderId?: number;
  client: ApiClient;
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number) => void;
  /**
   * Called when the SDK hits a `NetworkError` mid-chunk. Implementations should
   * resolve when connectivity is restored (e.g. via `NetInfo` on mobile, or the
   * `online` event on web). If absent, `NetworkError` bubbles up as a
   * `ChunkUploadError` immediately — the caller is responsible for retrying.
   */
  waitForReconnect?: () => Promise<void>;
  /**
   * When set, skip `/init` and re-query `/status` on the given upload id.
   * Resumes from the first missing chunk. If the id has expired server-side,
   * this throws `NotFoundError` from `/status`.
   */
  resumeFromUploadId?: string;
  retryBaseMs?: number;
  retryAttempts?: number;
}

export class ChunkUploadError extends SdkError {
  readonly uploadId: string;
  readonly chunkIndex: number;
  readonly cause: SdkError;

  constructor(uploadId: string, chunkIndex: number, cause: SdkError) {
    super(cause.status, `Chunk ${chunkIndex} upload failed: ${cause.message}`, cause.errorCode);
    this.name = 'ChunkUploadError';
    this.uploadId = uploadId;
    this.chunkIndex = chunkIndex;
    this.cause = cause;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface UploadOneChunkCtx {
  client: ApiClient;
  uploadId: string;
  chunkIndex: number;
  bytes: Blob | Uint8Array;
  signal?: AbortSignal;
  waitForReconnect?: () => Promise<void>;
  retryBaseMs: number;
  retryAttempts: number;
}

const FATAL_STATUSES = new Set([400, 403, 404, 409]);

async function uploadOneChunk(ctx: UploadOneChunkCtx): Promise<void> {
  let attempt = 0;
  const chunkPath = `/api/v1/files/upload/${encodeURIComponent(ctx.uploadId)}/chunk`;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (ctx.signal?.aborted) {
      throw ctx.signal.reason ?? new DOMException('Aborted', 'AbortError');
    }

    try {
      await ctx.client.uploadChunkBinary(
        chunkPath,
        ctx.bytes,
        {
          'X-Chunk-Index': String(ctx.chunkIndex),
          'Content-Type': 'application/octet-stream',
        },
        ctx.signal,
      );
      return;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;

      if (
        err instanceof AuthError ||
        err instanceof BadRequestError ||
        err instanceof ForbiddenError ||
        err instanceof NotFoundError ||
        err instanceof ConflictError ||
        (err instanceof SdkError && FATAL_STATUSES.has(err.status))
      ) {
        throw new ChunkUploadError(ctx.uploadId, ctx.chunkIndex, err as SdkError);
      }

      if (err instanceof NetworkError) {
        if (ctx.waitForReconnect) {
          logger.warn(
            'api',
            `chunkedUpload: network loss at chunk ${ctx.chunkIndex}, awaiting reconnect`,
          );
          await ctx.waitForReconnect();
          const status = await filesApi.getUploadStatus(ctx.uploadId);
          if (status.received_chunks.includes(ctx.chunkIndex)) return;
          continue;
        }
        throw new ChunkUploadError(ctx.uploadId, ctx.chunkIndex, err);
      }

      if (!(err instanceof SdkError)) {
        throw new ChunkUploadError(
          ctx.uploadId,
          ctx.chunkIndex,
          new SdkError(0, err instanceof Error ? err.message : 'unknown error'),
        );
      }

      attempt += 1;
      if (attempt >= ctx.retryAttempts) {
        throw new ChunkUploadError(ctx.uploadId, ctx.chunkIndex, err);
      }
      const delay = ctx.retryBaseMs * 2 ** (attempt - 1);
      logger.warn(
        'api',
        `chunkedUpload: chunk ${ctx.chunkIndex} attempt ${attempt} failed (${err.status}), retry in ${delay}ms`,
      );
      await sleep(delay, ctx.signal);
    }
  }
}

export async function runChunkedUpload(opts: RunChunkedUploadOptions): Promise<FileRecord> {
  if (opts.signal?.aborted) {
    throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
  }

  const retryBaseMs = opts.retryBaseMs ?? 1000;
  const retryAttempts = opts.retryAttempts ?? 3;

  let uploadId: string;
  let chunkSize: number;
  let totalChunks: number;
  const received = new Set<number>();

  if (opts.resumeFromUploadId) {
    const status = await filesApi.getUploadStatus(opts.resumeFromUploadId);
    uploadId = status.upload_id;
    chunkSize = status.chunk_size;
    totalChunks = status.total_chunks;
    for (const idx of status.received_chunks) received.add(idx);
  } else {
    if (opts.source.size <= 0) {
      throw new BadRequestError(400, 'Chunked upload source is empty');
    }
    const initReq: Parameters<typeof filesApi.initChunkedUpload>[0] = {
      filename: opts.filename,
      total_size: opts.source.size,
    };
    if (opts.mimeType !== undefined) initReq.mime_type = opts.mimeType;
    if (opts.folderId !== undefined) initReq.folder_id = opts.folderId;
    const init = await filesApi.initChunkedUpload(initReq);
    uploadId = init.upload_id;
    chunkSize = init.chunk_size;
    totalChunks = init.total_chunks;
  }

  // received.size * chunkSize over-counts if the last chunk is short AND already received.
  // Clamp to source.size for display purposes.
  let loadedBytes = Math.min(received.size * chunkSize, opts.source.size);
  opts.onProgress?.(loadedBytes, opts.source.size);

  for (let i = 0; i < totalChunks; i++) {
    if (opts.signal?.aborted) {
      throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    if (received.has(i)) continue;

    const offset = i * chunkSize;
    const length = Math.min(chunkSize, opts.source.size - offset);
    const bytes = await opts.source.readChunk(offset, length);

    const ctx: UploadOneChunkCtx = {
      client: opts.client,
      uploadId,
      chunkIndex: i,
      bytes,
      retryBaseMs,
      retryAttempts,
    };
    if (opts.signal !== undefined) ctx.signal = opts.signal;
    if (opts.waitForReconnect !== undefined) ctx.waitForReconnect = opts.waitForReconnect;

    await uploadOneChunk(ctx);

    received.add(i);
    loadedBytes = Math.min(loadedBytes + length, opts.source.size);
    opts.onProgress?.(loadedBytes, opts.source.size);
  }

  if (opts.signal?.aborted) {
    throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
  }

  return filesApi.completeChunkedUpload(uploadId);
}
