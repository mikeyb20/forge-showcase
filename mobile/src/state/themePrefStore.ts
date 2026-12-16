import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseThemePreference } from './themePref.ts';
import type { ThemePreference } from './themeMode.ts';

const KEY = 'forge_theme_pref';

/**
 * AsyncStorage-backed theme-preference store (local source of truth, mirrors the web
 * frontend's localStorage approach). The ThemeProvider seeds its state synchronously from
 * `getPreference()`, but AsyncStorage is Promise-based — so this keeps a synchronous shadow
 * cache and writes through asynchronously. Call `hydrate()` once at app boot before mounting
 * the provider; after that `getPreference()` is correct.
 */
export class ThemePrefStore {
  private cache: ThemePreference = 'system';

  async hydrate(): Promise<void> {
    try {
      this.cache = parseThemePreference(await AsyncStorage.getItem(KEY));
    } catch {
      // keep the default; the provider will resolve 'system' against useColorScheme()
    }
  }

  getPreference(): ThemePreference {
    return this.cache;
  }

  setPreference(p: ThemePreference): void {
    this.cache = p;
    AsyncStorage.setItem(KEY, p).catch(() => {});
  }
}
