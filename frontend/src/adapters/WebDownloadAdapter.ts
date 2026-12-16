import type {
  DownloadAdapter,
  DownloadOptions,
  DownloadResult,
} from '@forge/sdk';

export class WebDownloadAdapter implements DownloadAdapter {
  async download(opts: DownloadOptions): Promise<DownloadResult> {
    const res = await fetch(opts.url, {
      headers: opts.headers,
      credentials: opts.credentialsMode,
    });
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition');
    const filename = cd?.match(/filename="(.+)"/)?.[1];
    const contentType = res.headers.get('content-type') ?? undefined;
    const result: DownloadResult = { status: res.status, blob };
    if (filename !== undefined) result.filename = filename;
    if (contentType !== undefined) result.contentType = contentType;
    return result;
  }
}
