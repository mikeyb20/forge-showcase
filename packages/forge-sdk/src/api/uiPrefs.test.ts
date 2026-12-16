import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { uiPrefsApi } from './uiPrefs.ts';
import { DEFAULT_NAV_MENU } from '../core/navMenu.ts';

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.put.mockReset();
});

describe('fix 59: uiPrefsApi', () => {
  test('never saved: the default menu, saved = false', async () => {
    mockClient.get.mockResolvedValue({ key: 'nav_menu', value: null, updated_at: null });
    const res = await uiPrefsApi.navMenu();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/me/ui-prefs/nav_menu');
    expect(res).toEqual({ menu: DEFAULT_NAV_MENU, saved: false });
  });

  test('a saved menu comes back tidied', async () => {
    mockClient.get.mockResolvedValue({
      key: 'nav_menu',
      value: { folders: [{ id: 'all', name: 'All', items: ['/'] }] },
      updated_at: '2026-12-10T16:00:00.000Z',
    });
    const res = await uiPrefsApi.navMenu();
    expect(res.saved).toBe(true);
    expect(res.menu.folders[0]!.items[0]).toBe('/');
    expect(res.menu.folders[0]!.items).toHaveLength(12);
  });

  test('save sends {value} and returns what the server saved', async () => {
    mockClient.put.mockImplementation(async (_p: string, body: { value: unknown }) => ({
      key: 'nav_menu', value: body.value, updated_at: '2026-12-10T16:00:00.000Z',
    }));
    const out = await uiPrefsApi.saveNavMenu(DEFAULT_NAV_MENU);
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/me/ui-prefs/nav_menu', { value: DEFAULT_NAV_MENU });
    expect(out).toEqual(DEFAULT_NAV_MENU);
  });
});
