import { getApiClient } from '../configure.ts';
import { normalizeNavMenu, type NavMenu } from '../core/navMenu.ts';

/** UI preference keys the server knows (fix list 59). */
export type UiPrefKey = 'nav_menu';

export interface UiPref<T> {
  key: UiPrefKey;
  /** Null when the user never saved one. */
  value: T | null;
  updatedAt: string | null;
}

interface RawUiPref {
  key: UiPrefKey;
  value: unknown;
  updated_at: string | null;
}

export const uiPrefsApi = {
  /** The caller's saved value for `key` (null when never saved). */
  async get(key: UiPrefKey): Promise<UiPref<unknown>> {
    const raw = await getApiClient().get<RawUiPref>(`/api/v1/me/ui-prefs/${key}`);
    return { key: raw.key, value: raw.value ?? null, updatedAt: raw.updated_at ?? null };
  },

  /** Saves `value`; returns it as the server tidied and saved it. */
  async put(key: UiPrefKey, value: unknown): Promise<UiPref<unknown>> {
    const raw = await getApiClient().put<RawUiPref>(`/api/v1/me/ui-prefs/${key}`, { value });
    return { key: raw.key, value: raw.value ?? null, updatedAt: raw.updated_at ?? null };
  },

  /** The menu folders: the saved menu, or the default when none is saved. */
  async navMenu(): Promise<{ menu: NavMenu; saved: boolean }> {
    const pref = await uiPrefsApi.get('nav_menu');
    return { menu: normalizeNavMenu(pref.value), saved: pref.value !== null };
  },

  /** Saves the menu folders and returns them as saved. */
  async saveNavMenu(menu: NavMenu): Promise<NavMenu> {
    const pref = await uiPrefsApi.put('nav_menu', menu);
    return normalizeNavMenu(pref.value);
  },
};
