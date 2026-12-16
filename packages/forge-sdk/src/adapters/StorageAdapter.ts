export interface StorageAdapter {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;

  getSecure(key: string): string | null;
  setSecure(key: string, value: string): void;
  removeSecure(key: string): void;
}

export const STORAGE_KEY_REFRESH_TOKEN = 'forge_refresh_token';
