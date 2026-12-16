export interface DownloadOptions {
  url: string;
  headers: Record<string, string>;
  credentialsMode: 'include' | 'same-origin' | 'omit';
  // Known filename for the download (the URL often lacks it, e.g.
  // /files/:id/download). Used by platform adapters to name the saved file.
  fileName?: string | undefined;
  // 'save' persists to the device filesystem (platform-defined location);
  // 'share' routes to the platform share sheet. Defaults to 'save'.
  // Web ignores this and always triggers a browser download.
  disposition?: 'save' | 'share' | undefined;
}

export interface DownloadResult {
  status: number;
  blob: unknown;
  filename?: string;
  contentType?: string;
}

export interface DownloadAdapter {
  download(opts: DownloadOptions): Promise<DownloadResult>;
}
