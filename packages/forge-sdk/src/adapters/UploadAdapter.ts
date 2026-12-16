export interface UploadProgress {
  loaded: number;
  total: number;
}

export interface UploadOptions {
  url: string;
  formData: unknown;
  headers: Record<string, string>;
  credentialsMode: 'include' | 'same-origin' | 'omit';
  onProgress?: (p: UploadProgress) => void;
  signal?: AbortSignal;
}

export interface UploadResult {
  status: number;
  body: string;
}

export interface UploadAdapter {
  upload(opts: UploadOptions): Promise<UploadResult>;
}
