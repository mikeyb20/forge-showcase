import type { StorageAdapter } from '@forge/sdk';

export class WebStorageAdapter implements StorageAdapter {
  get(key: string): string | null {
    return localStorage.getItem(key);
  }
  set(key: string, value: string): void {
    localStorage.setItem(key, value);
  }
  remove(key: string): void {
    localStorage.removeItem(key);
  }

  getSecure(_key: string): string | null {
    return null;
  }
  setSecure(_key: string, _value: string): void {
    // no-op: web uses HttpOnly cookies for secure data
  }
  removeSecure(_key: string): void {
    // no-op
  }
}
