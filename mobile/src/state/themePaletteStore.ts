import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_THEME_NAME, parseThemeName, type ThemeName } from '@forge/sdk';

export const THEME_PALETTE_KEY = 'forge_theme_palette';

/**
 * AsyncStorage-backed colour-palette store (local only, no server sync). Same shape as
 * ThemePrefStore: a synchronous shadow cache the ThemeProvider seeds from, written through
 * asynchronously. Call `hydrate()` once at app boot before mounting the provider.
 */
export class ThemePaletteStore {
  private cache: ThemeName = DEFAULT_THEME_NAME;

  async hydrate(): Promise<void> {
    try {
      this.cache = parseThemeName(await AsyncStorage.getItem(THEME_PALETTE_KEY));
    } catch {
      // keep the default palette
    }
  }

  getThemeName(): ThemeName {
    return this.cache;
  }

  setThemeName(name: ThemeName): void {
    this.cache = parseThemeName(name);
    AsyncStorage.setItem(THEME_PALETTE_KEY, this.cache).catch(() => {});
  }
}
