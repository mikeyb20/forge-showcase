import type { ThemeMode } from '@forge/sdk';

/** User-facing theme preference. 'system' follows the OS color scheme. */
export type ThemePreference = 'dark' | 'light' | 'system';

/**
 * Resolve the effective theme mode from a preference + the OS color scheme.
 * Pure (no React/RN). Chunk 59 always calls this with ('dark', null) → 'dark';
 * chunk 60 will pass the stored theme_pref + useColorScheme() unchanged.
 *
 * systemScheme accepts RN useColorScheme()'s return type ('light'|'dark'|null|undefined);
 * anything that isn't 'light' falls back to 'dark'.
 */
export function resolveThemeMode(
  preference: ThemePreference,
  systemScheme: 'light' | 'dark' | null | undefined,
): ThemeMode {
  if (preference === 'system') {
    return systemScheme === 'light' ? 'light' : 'dark';
  }
  return preference;
}
