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

import { DECK_MODE_KEY, DeckModeStore } from './deckModeStore.ts';

beforeEach(() => {
  store.clear();
  mockAsyncStorage.getItem.mockClear();
  mockAsyncStorage.setItem.mockClear();
});

describe('DeckModeStore', () => {
  test('defaults to bars', async () => {
    const s = new DeckModeStore();
    expect(s.getMode()).toBe('bars');
    expect(await s.hydrate()).toBe('bars');
  });

  test('hydrates a stored mode once', async () => {
    store.set(DECK_MODE_KEY, 'ring');
    const s = new DeckModeStore();
    expect(await s.hydrate()).toBe('ring');
    await s.hydrate();
    expect(mockAsyncStorage.getItem).toHaveBeenCalledTimes(1);
    expect(s.getMode()).toBe('ring');
  });

  test('unknown stored value and read failure fall back to bars', async () => {
    store.set(DECK_MODE_KEY, 'lava');
    expect(await new DeckModeStore().hydrate()).toBe('bars');
    mockAsyncStorage.getItem.mockRejectedValueOnce(new Error('boom'));
    expect(await new DeckModeStore().hydrate()).toBe('bars');
  });

  test('setMode persists and survives a fresh store', async () => {
    const s = new DeckModeStore();
    s.setMode('ring');
    expect(s.getMode()).toBe('ring');
    expect(mockAsyncStorage.setItem).toHaveBeenCalledWith(DECK_MODE_KEY, 'ring');
    expect(await new DeckModeStore().hydrate()).toBe('ring');
  });

  test('a set during hydration wins over the stored value', async () => {
    store.set(DECK_MODE_KEY, 'bars');
    const s = new DeckModeStore();
    const p = s.hydrate();
    s.setMode('ring');
    expect(await p).toBe('ring');
  });

  test('persist failure is swallowed', () => {
    mockAsyncStorage.setItem.mockRejectedValueOnce(new Error('full'));
    const s = new DeckModeStore();
    expect(() => s.setMode('ring')).not.toThrow();
    expect(s.getMode()).toBe('ring');
  });
});
