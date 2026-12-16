import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import { DEFAULT_FONT_NAME, resolveTheme, usersApi, type FontName, type ThemeName } from '@forge/sdk';
import { resolveThemeMode, type ThemePreference } from '../state/themeMode.ts';
import type { ThemePrefStore } from '../state/themePrefStore.ts';
import type { ThemePaletteStore } from '../state/themePaletteStore.ts';
import type { ThemeFontStore } from '../state/themeFontStore.ts';
import { FontContext } from './FontContext.ts';
import { ThemeContext } from './ThemeContext.ts';
import { ThemePreferenceContext } from './ThemePreferenceContext.ts';

export interface ThemeProviderProps {
  children: ReactNode;
  /** Local source of truth for the theme preference (hydrated at boot). */
  store: ThemePrefStore;
  /** Local-only source of truth for the colour palette (hydrated at boot). */
  paletteStore: ThemePaletteStore;
  /** Local-only font choice (F-33). Without it the app keeps the default font. */
  fontStore?: ThemeFontStore;
}

export function ThemeProvider({ children, store, paletteStore, fontStore }: ThemeProviderProps) {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => store.getPreference());
  const systemScheme = useColorScheme(); // 'light' | 'dark' | null
  const mode = resolveThemeMode(preference, systemScheme);
  const [themeName, setThemeNameState] = useState<ThemeName>(() => paletteStore.getThemeName());
  const [fontName, setFontNameState] = useState<FontName>(
    () => fontStore?.getFontName() ?? DEFAULT_FONT_NAME,
  );
  const theme = useMemo(() => resolveTheme(mode, themeName), [mode, themeName]);

  const setPreference = useCallback(
    (p: ThemePreference) => {
      setPreferenceState(p);
      store.setPreference(p); // local source of truth
      // Best-effort server sync. The provider sits above AuthProvider, so this may 401 when
      // signed out — swallow it; AsyncStorage already holds the authoritative value.
      usersApi.updateMe({ themePref: p }).catch(() => {});
    },
    [store],
  );

  const setThemeName = useCallback(
    (name: ThemeName) => {
      setThemeNameState(name);
      paletteStore.setThemeName(name); // local only — no server sync
    },
    [paletteStore],
  );

  const setFontName = useCallback(
    (name: FontName) => {
      setFontNameState(name);
      fontStore?.setFontName(name); // local only — no server sync
    },
    [fontStore],
  );

  const prefValue = useMemo(
    () => ({ preference, mode, setPreference, themeName, setThemeName, fontName, setFontName }),
    [preference, mode, setPreference, themeName, setThemeName, fontName, setFontName],
  );

  return (
    <ThemeContext value={theme}>
      <ThemePreferenceContext value={prefValue}>
        <FontContext value={fontName}>{children}</FontContext>
      </ThemePreferenceContext>
    </ThemeContext>
  );
}
