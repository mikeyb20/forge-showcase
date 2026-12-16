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

import { THEME_FONT_KEY, ThemeFontStore } from './themeFontStore.ts';

beforeEach(() => {
  store.clear();
  mockAsyncStorage.getItem.mockClear();
  mockAsyncStorage.setItem.mockClear();
});

// AC-144: the font choice is kept per device.
describe('ThemeFontStore', () => {
  test('defaults to Inter before and after hydrating an empty store', async () => {
    const s = new ThemeFontStore();
    expect(s.getFontName()).toBe('inter');
    await s.hydrate();
    expect(s.getFontName()).toBe('inter');
    expect(mockAsyncStorage.getItem).toHaveBeenCalledWith(THEME_FONT_KEY);
  });

  test('hydrates a stored font and falls back to Inter for unknown values or read errors', async () => {
    store.set(THEME_FONT_KEY, 'opendyslexic');
    const s = new ThemeFontStore();
    await s.hydrate();
    expect(s.getFontName()).toBe('opendyslexic');

    store.set(THEME_FONT_KEY, 'wingdings');
    const t = new ThemeFontStore();
    await t.hydrate();
    expect(t.getFontName()).toBe('inter');

    mockAsyncStorage.getItem.mockRejectedValueOnce(new Error('boom'));
    const u = new ThemeFontStore();
    await u.hydrate();
    expect(u.getFontName()).toBe('inter');
  });

  test('setFontName updates the cache and persists; a write failure is swallowed', async () => {
    const s = new ThemeFontStore();
    s.setFontName('lexend');
    expect(s.getFontName()).toBe('lexend');
    expect(mockAsyncStorage.setItem).toHaveBeenCalledWith('forge_theme_font', 'lexend');
    const fresh = new ThemeFontStore();
    await fresh.hydrate();
    expect(fresh.getFontName()).toBe('lexend');

    mockAsyncStorage.setItem.mockRejectedValueOnce(new Error('full'));
    expect(() => s.setFontName('system')).not.toThrow();
    expect(s.getFontName()).toBe('system');
  });
});
