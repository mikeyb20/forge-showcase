import { beforeEach, describe, expect, test, vi } from 'vitest';

const { store, mockAsyncStorage } = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    mockAsyncStorage: {
      getItem: vi.fn(async (k: string) => store.get(k) ?? null),
      setItem: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
    },
  };
});

vi.mock('@react-native-async-storage/async-storage', () => ({ default: mockAsyncStorage }));

import { DEFAULT_THEME_NAME } from '@forge/sdk';
import { THEME_PALETTE_KEY, ThemePaletteStore } from './themePaletteStore.ts';

beforeEach(() => {
  store.clear();
  mockAsyncStorage.getItem.mockClear();
  mockAsyncStorage.setItem.mockClear();
});

describe('ThemePaletteStore', () => {
  test('defaults to the brand palette before and after hydrating an empty store', async () => {
    const s = new ThemePaletteStore();
    expect(s.getThemeName()).toBe(DEFAULT_THEME_NAME);
    await s.hydrate();
    expect(s.getThemeName()).toBe(DEFAULT_THEME_NAME);
    expect(mockAsyncStorage.getItem).toHaveBeenCalledWith(THEME_PALETTE_KEY);
  });

  test('keeps a stored earlier palette (night-forge) after the default changed', async () => {
    store.set(THEME_PALETTE_KEY, 'night-forge');
    const s = new ThemePaletteStore();
    await s.hydrate();
    expect(s.getThemeName()).toBe('night-forge');
  });

  test('hydrates a valid stored palette', async () => {
    store.set(THEME_PALETTE_KEY, 'dusk-paper');
    const s = new ThemePaletteStore();
    await s.hydrate();
    expect(s.getThemeName()).toBe('dusk-paper');
  });

  test('unknown stored value falls back to the default', async () => {
    store.set(THEME_PALETTE_KEY, 'neon-pink');
    const s = new ThemePaletteStore();
    await s.hydrate();
    expect(s.getThemeName()).toBe(DEFAULT_THEME_NAME);
  });

  test('storage read failure keeps the default', async () => {
    mockAsyncStorage.getItem.mockRejectedValueOnce(new Error('boom'));
    const s = new ThemePaletteStore();
    await s.hydrate();
    expect(s.getThemeName()).toBe(DEFAULT_THEME_NAME);
  });

  test('setThemeName updates the cache and persists under the palette key', async () => {
    const s = new ThemePaletteStore();
    s.setThemeName('graphite-amber');
    expect(s.getThemeName()).toBe('graphite-amber');
    expect(mockAsyncStorage.setItem).toHaveBeenCalledWith(THEME_PALETTE_KEY, 'graphite-amber');
    const fresh = new ThemePaletteStore();
    await fresh.hydrate();
    expect(fresh.getThemeName()).toBe('graphite-amber');
  });

  test('persist failure is swallowed and the cache still updates', () => {
    mockAsyncStorage.setItem.mockRejectedValueOnce(new Error('full'));
    const s = new ThemePaletteStore();
    expect(() => s.setThemeName('dusk-paper')).not.toThrow();
    expect(s.getThemeName()).toBe('dusk-paper');
  });
});
