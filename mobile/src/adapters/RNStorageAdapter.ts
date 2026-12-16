import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import {
  STORAGE_KEY_REFRESH_TOKEN,
  type StorageAdapter,
} from '@forge/sdk';

// The SDK's StorageAdapter interface is synchronous (get returns string|null),
// but AsyncStorage and SecureStore are Promise-based. RNStorageAdapter maintains
// an in-memory Map as a synchronous shadow of the persistent stores, and
// writes through asynchronously. Call `hydrate()` once at app boot before any
// consumer reads; after that, the sync API is correct.
export class RNStorageAdapter implements StorageAdapter {
  private readonly cache = new Map<string, string>();
  private readonly secureKeys = new Set<string>([STORAGE_KEY_REFRESH_TOKEN]);

  async hydrate(): Promise<void> {
    try {
      const keys = await AsyncStorage.getAllKeys();
      if (keys.length > 0) {
        const entries = await AsyncStorage.multiGet(keys);
        for (const [k, v] of entries) {
          if (v !== null) this.cache.set(k, v);
        }
      }
    } catch (e) {
      console.warn('[RNStorageAdapter] AsyncStorage hydrate failed', e);
    }
    for (const k of this.secureKeys) {
      try {
        const v = await SecureStore.getItemAsync(k);
        if (v !== null) this.cache.set(k, v);
      } catch (e) {
        console.warn(`[RNStorageAdapter] SecureStore hydrate failed for ${k}`, e);
      }
    }
  }

  get(key: string): string | null {
    return this.cache.get(key) ?? null;
  }

  set(key: string, value: string): void {
    this.cache.set(key, value);
    AsyncStorage.setItem(key, value).catch((e) =>
      console.warn(`[RNStorageAdapter] AsyncStorage.setItem(${key}) failed`, e),
    );
  }

  remove(key: string): void {
    this.cache.delete(key);
    AsyncStorage.removeItem(key).catch((e) =>
      console.warn(`[RNStorageAdapter] AsyncStorage.removeItem(${key}) failed`, e),
    );
  }

  getSecure(key: string): string | null {
    return this.cache.get(key) ?? null;
  }

  setSecure(key: string, value: string): void {
    this.secureKeys.add(key);
    this.cache.set(key, value);
    SecureStore.setItemAsync(key, value).catch((e) =>
      console.warn(`[RNStorageAdapter] SecureStore.setItemAsync(${key}) failed`, e),
    );
  }

  removeSecure(key: string): void {
    this.cache.delete(key);
    SecureStore.deleteItemAsync(key).catch((e) =>
      console.warn(`[RNStorageAdapter] SecureStore.deleteItemAsync(${key}) failed`, e),
    );
  }
}
