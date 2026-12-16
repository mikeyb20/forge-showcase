import type { ThemePreference } from './themeMode.ts';

/** All valid theme-preference values (used by the parser and the Settings toggle). */
export const THEME_PREF_VALUES: readonly ThemePreference[] = ['dark', 'light', 'system'];

/**
 * Validate a stored/raw theme preference; unknown/null/undefined → 'system'. Pure (no React/RN),
 * so the persistence layer can sanitize whatever AsyncStorage returns. Total function — no throw.
 */
export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  return THEME_PREF_VALUES.includes(raw as ThemePreference) ? (raw as ThemePreference) : 'system';
}
