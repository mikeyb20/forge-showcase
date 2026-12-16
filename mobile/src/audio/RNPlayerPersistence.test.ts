import { beforeEach, describe, expect, test, vi } from 'vitest';

const { store, mockAsyncStorage } = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    mockAsyncStorage: {
      multiGet: vi.fn(async (keys: string[]) => keys.map((k) => [k, store.get(k) ?? null])),
      setItem: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
    },
  };
});

vi.mock('@react-native-async-storage/async-storage', () => ({ default: mockAsyncStorage }));

import { RNPlayerPersistence } from './RNPlayerPersistence.ts';

beforeEach(() => {
  store.clear();
  mockAsyncStorage.multiGet.mockClear();
  mockAsyncStorage.setItem.mockClear();
});

describe('RNPlayerPersistence defaults (empty store)', () => {
  test('returns sensible defaults before anything is set', async () => {
    const p = new RNPlayerPersistence();
    await p.hydrate();
    expect(p.getShuffle()).toBe(false);
    expect(p.getRepeat()).toBe('off');
    expect(p.getCrossfade()).toBe(0);
    expect(p.getVolume()).toBe(1);
    expect(p.getMuted()).toBe(false);
  });
});

describe('RNPlayerPersistence round-trip', () => {
  test('set then re-hydrate restores all values', async () => {
    const p1 = new RNPlayerPersistence();
    await p1.hydrate();
    p1.setShuffle(true);
    p1.setRepeat('all');
    p1.setCrossfade(6);
    p1.setVolume(0.42);
    p1.setMuted(true);

    // A fresh instance hydrating from the same (mocked) store sees the writes.
    const p2 = new RNPlayerPersistence();
    await p2.hydrate();
    expect(p2.getShuffle()).toBe(true);
    expect(p2.getRepeat()).toBe('all');
    expect(p2.getCrossfade()).toBe(6);
    expect(p2.getVolume()).toBeCloseTo(0.42);
    expect(p2.getMuted()).toBe(true);
  });

  test('writes are persisted through to AsyncStorage', () => {
    const p = new RNPlayerPersistence();
    p.setRepeat('one');
    expect(mockAsyncStorage.setItem).toHaveBeenCalledWith('forge_player_repeat', 'one');
  });
});

describe('RNPlayerPersistence guards against bad stored values', () => {
  test('invalid repeat mode falls back to off', async () => {
    store.set('forge_player_repeat', 'sideways');
    const p = new RNPlayerPersistence();
    await p.hydrate();
    expect(p.getRepeat()).toBe('off');
  });

  test('non-numeric volume/crossfade fall back to defaults', async () => {
    store.set('forge_player_volume', 'loud');
    store.set('forge_player_crossfade', '');
    const p = new RNPlayerPersistence();
    await p.hydrate();
    expect(p.getVolume()).toBe(1);
    expect(p.getCrossfade()).toBe(0);
  });

  test('volume of 0 is preserved (not treated as missing)', async () => {
    store.set('forge_player_volume', '0');
    const p = new RNPlayerPersistence();
    await p.hydrate();
    expect(p.getVolume()).toBe(0);
  });
});
