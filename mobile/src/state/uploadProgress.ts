import { CHUNKED_UPLOAD_THRESHOLD_BYTES, formatBytes } from '@forge/sdk';

export { CHUNKED_UPLOAD_THRESHOLD_BYTES };

export type UploadStatus = 'pending' | 'uploading' | 'success' | 'error' | 'canceled';

export interface UploadProgressBytes {
  loaded: number;
  total: number;
}

export interface UploadInput {
  name: string;
  size: number;
  uri: string;
  mimeType: string | undefined;
}

export function isChunked(sizeBytes: number): boolean {
  return sizeBytes >= CHUNKED_UPLOAD_THRESHOLD_BYTES;
}

export function percentLoaded(p: UploadProgressBytes): number {
  if (p.total <= 0) return 0;
  return Math.min(100, Math.floor((p.loaded / p.total) * 100));
}

export function formatBytesProgress(p: UploadProgressBytes): string {
  return `${formatBytes(p.loaded)} / ${formatBytes(p.total)}`;
}
