import { createContext } from 'react';
import type { FontName, ThemeMode, ThemeName } from '@forge/sdk';
import type { ThemePreference } from '../state/themeMode.ts';

/** Separate from ThemeContext (which holds the resolved color/token map) so chunk-59's
 *  useTheme(): ResolvedTheme stays unchanged. This carries the user preference + the resolved
 *  mode + the setter, for the Settings toggle and the themed StatusBar. */
export interface ThemePreferenceValue {
  preference: ThemePreference;
  mode: ThemeMode;
  setPreference: (p: ThemePreference) => void;
  /** Selected colour palette (local only). */
  themeName: ThemeName;
  setThemeName: (name: ThemeName) => void;
  /** Font for all app text (F-33, local only). */
  fontName: FontName;
  setFontName: (name: FontName) => void;
}

export const ThemePreferenceContext = createContext<ThemePreferenceValue | null>(null);
