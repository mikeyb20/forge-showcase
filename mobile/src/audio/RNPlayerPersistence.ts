import AsyncStorage from '@react-native-async-storage/async-storage';
import type { RepeatMode } from '@forge/sdk';
import type { PlayerPersistence } from '@forge/sdk-react';

// Storage keys mirror the web frontend's localStorage keys (the stores are
// separate per-platform, but keeping the names aligned makes the contract obvious).
const KEYS = {
  shuffle: 'forge_player_shuffle',
  repeat: 'forge_player_repeat',
  crossfade: 'forge_player_crossfade',
  volume: 'forge_player_volume',
  muted: 'forge_player_muted',
} as const;

const REPEAT_MODES: readonly RepeatMode[] = ['off', 'all', 'one'];

/**
 * AsyncStorage-backed `PlayerPersistence` for mobile.
 *
 * The SDK's `PlayerProvider` reads persisted values synchronously inside
 * `useState` initializers, but AsyncStorage is Promise-based — so this keeps an
 * in-memory cache as a synchronous shadow and writes through asynchronously.
 * Call `hydrate()` once at app boot (before mounting `PlayerProvider`); after
 * that the sync getters are correct.
 */
export class RNPlayerPersistence implements PlayerPersistence {
  private readonly cache = new Map<string, string>();

  async hydrate(): Promise<void> {
    try {
      const entries = await AsyncStorage.multiGet(Object.values(KEYS));
      for (const [k, v] of entries) {
        if (v !== null) this.cache.set(k, v);
      }
    } catch (e) {
      console.warn('[RNPlayerPersistence] hydrate failed', e);
    }
  }

  getShuffle(): boolean {
    return this.cache.get(KEYS.shuffle) === 'true';
  }
  setShuffle(v: boolean): void {
    this.write(KEYS.shuffle, v ? 'true' : 'false');
  }

  getRepeat(): RepeatMode {
    const v = this.cache.get(KEYS.repeat);
    return v !== undefined && REPEAT_MODES.includes(v as RepeatMode) ? (v as RepeatMode) : 'off';
  }
  setRepeat(m: RepeatMode): void {
    this.write(KEYS.repeat, m);
  }

  getCrossfade(): number {
    return this.readNumber(KEYS.crossfade, 0);
  }
  setCrossfade(s: number): void {
    this.write(KEYS.crossfade, String(s));
  }

  getVolume(): number {
    return this.readNumber(KEYS.volume, 1);
  }
  setVolume(v: number): void {
    this.write(KEYS.volume, String(v));
  }

  getMuted(): boolean {
    return this.cache.get(KEYS.muted) === 'true';
  }
  setMuted(m: boolean): void {
    this.write(KEYS.muted, m ? 'true' : 'false');
  }

  private readNumber(key: string, fallback: number): number {
    const raw = this.cache.get(key);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }

  private write(key: string, value: string): void {
    this.cache.set(key, value);
    AsyncStorage.setItem(key, value).catch((e) =>
      console.warn(`[RNPlayerPersistence] setItem(${key}) failed`, e),
    );
  }
}
