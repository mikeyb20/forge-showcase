import type { UploadAdapter, UploadOptions, UploadResult } from '@forge/sdk';
import { NetworkError } from '@forge/sdk';

// React Native ships an XMLHttpRequest polyfill with the same surface as web
// XHR, including `upload.onprogress`. Multipart uploads use this adapter; the
// chunked-upload binary path uses fetch via ApiClient.uploadChunkBinary plus a
// ChunkSource implementation (see RNFileChunkSource).
export class RNUploadAdapter implements UploadAdapter {
  upload(opts: UploadOptions): Promise<UploadResult> {
    return new Promise((resolve, reject) => {
      if (opts.signal?.aborted) {
        reject(opts.signal.reason ?? new DOMException('Aborted', 'AbortError'));
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open('POST', opts.url);
      xhr.withCredentials = opts.credentialsMode === 'include';
      for (const [k, v] of Object.entries(opts.headers)) {
        xhr.setRequestHeader(k, v);
      }
      if (opts.onProgress) {
        xhr.upload.addEventListener('progress', (e) => {
          if (e.lengthComputable && opts.onProgress) {
            opts.onProgress({ loaded: e.loaded, total: e.total });
          }
        });
      }
      xhr.onload = () => resolve({ status: xhr.status, body: xhr.responseText });
      xhr.onerror = () => reject(new NetworkError('upload network error'));
      xhr.onabort = () =>
        reject(opts.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      opts.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
      xhr.send(opts.formData as XMLHttpRequestBodyInit);
    });
  }
}
