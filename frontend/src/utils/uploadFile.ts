import {
  CHUNKED_UPLOAD_THRESHOLD_BYTES,
  blobChunkSource,
  getApiClient,
  runChunkedUpload,
} from '@forge/sdk';
import type { FileRecord } from '@forge/sdk';

/**
 * Upload one browser File. Files under CHUNKED_UPLOAD_THRESHOLD_BYTES go in one request;
 * bigger ones use the resumable chunked endpoints, so the server never holds more than
 * one 5 MB chunk of them in memory and files over the single-shot cap still upload.
 */
export async function uploadBrowserFile(
  file: File,
  opts: { folderId?: number; onProgress?: (loaded: number, total: number) => void } = {},
): Promise<FileRecord> {
  const folderId = opts.folderId !== undefined && opts.folderId > 0 ? opts.folderId : undefined;
  if (file.size >= CHUNKED_UPLOAD_THRESHOLD_BYTES) {
    return runChunkedUpload({
      source: blobChunkSource(file),
      filename: file.name,
      ...(file.type ? { mimeType: file.type } : {}),
      ...(folderId !== undefined ? { folderId } : {}),
      client: getApiClient(),
      ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
    });
  }
  const formData = new FormData();
  formData.append('file', file);
  if (folderId !== undefined) formData.append('folder_id', String(folderId));
  return getApiClient().uploadFileWithProgress<FileRecord>(
    '/api/v1/files/upload',
    formData,
    opts.onProgress,
  );
}
