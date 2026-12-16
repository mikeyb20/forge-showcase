import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_FONT_NAME, parseFontName, type FontName } from '@forge/sdk';

export const THEME_FONT_KEY = 'forge_theme_font';

/**
 * AsyncStorage-backed font choice (F-33; local to this device, no server sync). Same shape as
 * ThemePaletteStore: a synchronous cache the ThemeProvider seeds from, written through
 * asynchronously. Call `hydrate()` once at boot before mounting the provider.
 */
export class ThemeFontStore {
  private cache: FontName = DEFAULT_FONT_NAME;

  async hydrate(): Promise<void> {
    try {
      this.cache = parseFontName(await AsyncStorage.getItem(THEME_FONT_KEY));
    } catch {
      // keep the default font
    }
  }

  getFontName(): FontName {
    return this.cache;
  }

  setFontName(name: FontName): void {
    this.cache = parseFontName(name);
    AsyncStorage.setItem(THEME_FONT_KEY, this.cache).catch(() => {});
  }
}
