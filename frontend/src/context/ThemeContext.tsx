import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { usersApi, parseThemeName, parseFontName, type FontName, type ThemeName } from '@forge/sdk';
import { logger } from '../utils/logger.ts';

type Theme = 'dark' | 'light' | 'system';

interface ThemeContextValue {
  theme: Theme;
  resolvedTheme: 'dark' | 'light';
  setTheme: (theme: Theme) => void;
  /** Named colour palette (Night Forge, Graphite & Amber, Dusk Paper). Local to this browser. */
  palette: ThemeName;
  setPalette: (palette: ThemeName) => void;
  /** Font for all text (F-33). Local to this browser, like the palette. */
  font: FontName;
  setFont: (font: FontName) => void;
}

const STORAGE_KEY = 'theme';
// Read by the inline script in index.html too (sets data-theme before first paint).
const PALETTE_KEY = 'theme-palette';
// Also read by index.html's pre-paint script (sets data-font, so no flash of the old font).
const FONT_KEY = 'theme-font';

function loadFont(): FontName {
  try {
    return parseFontName(localStorage.getItem(FONT_KEY));
  } catch {
    return parseFontName(null);
  }
}

function loadPalette(): ThemeName {
  try {
    return parseThemeName(localStorage.getItem(PALETTE_KEY));
  } catch {
    return parseThemeName(null);
  }
}

function prefersDark(): boolean {
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function loadTheme(): Theme {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === 'dark' || stored === 'light' || stored === 'system') return stored;
  return 'dark';
}

// eslint-disable-next-line react-refresh/only-export-components
export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(loadTheme);
  const [osDark, setOsDark] = useState(prefersDark);
  const [palette, setPaletteState] = useState<ThemeName>(loadPalette);
  const [font, setFontState] = useState<FontName>(loadFont);

  const resolvedTheme = useMemo<'dark' | 'light'>(() => {
    if (theme === 'system') return osDark ? 'dark' : 'light';
    return theme;
  }, [theme, osDark]);

  // Apply .light class to <html>. Also set color-scheme so native controls (date/time
  // pickers, scrollbars) render in the matching palette — without it the picker glyph in
  // <input type="datetime-local"> stays dark-on-dark in dark mode.
  useEffect(() => {
    if (resolvedTheme === 'light') {
      document.documentElement.classList.add('light');
    } else {
      document.documentElement.classList.remove('light');
    }
    document.documentElement.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);

  useEffect(() => {
    document.documentElement.dataset.theme = palette;
  }, [palette]);

  // The default font needs no attribute: index.css's :root already uses Inter.
  useEffect(() => {
    if (font === 'inter') delete document.documentElement.dataset.font;
    else document.documentElement.dataset.font = font;
  }, [font]);

  // Listen for system theme changes
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => setOsDark(mq.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const setTheme = useCallback((newTheme: Theme) => {
    setThemeState(newTheme);
    localStorage.setItem(STORAGE_KEY, newTheme);
    usersApi.updateMe({ themePref: newTheme }).catch((e) => {
      logger.warn('api', 'Failed to sync theme preference', e);
    });
  }, []);

  const setPalette = useCallback((next: ThemeName) => {
    setPaletteState(next);
    try {
      localStorage.setItem(PALETTE_KEY, next);
    } catch (e) {
      logger.warn('ui', 'Failed to save theme palette', e);
    }
  }, []);

  const setFont = useCallback((next: FontName) => {
    setFontState(next);
    try {
      localStorage.setItem(FONT_KEY, next);
    } catch (e) {
      logger.warn('ui', 'Failed to save font', e);
    }
  }, []);

  const value: ThemeContextValue = useMemo(() => ({
    theme,
    resolvedTheme,
    setTheme,
    palette,
    setPalette,
    font,
    setFont,
  }), [theme, resolvedTheme, setTheme, palette, setPalette, font, setFont]);

  return (
    <ThemeContext value={value}>
      {children}
    </ThemeContext>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (context === null) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
}
