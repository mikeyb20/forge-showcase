import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_DECK_MODE, parseDeckMode, type DeckMode } from './deckVisualizer.ts';

export const DECK_MODE_KEY = 'forge_deck_mode';

/**
 * AsyncStorage-backed Forge Deck visualizer mode (local only). Same shape as
 * ThemePaletteStore: a synchronous cache written through asynchronously. Unlike
 * the palette it isn't needed at boot, so `hydrate()` is lazy and memoised; the
 * NowPlaying deck calls it on mount.
 */
export class DeckModeStore {
  private cache: DeckMode = DEFAULT_DECK_MODE;
  private hydration: Promise<DeckMode> | null = null;
  private dirty = false;

  hydrate(): Promise<DeckMode> {
    if (!this.hydration) {
      this.hydration = AsyncStorage.getItem(DECK_MODE_KEY)
        .then((raw) => {
          // A set() that landed while reading wins over the stored value.
          if (!this.dirty) this.cache = parseDeckMode(raw);
          return this.cache;
        })
        .catch(() => this.cache);
    }
    return this.hydration;
  }

  getMode(): DeckMode {
    return this.cache;
  }

  setMode(mode: DeckMode): void {
    this.cache = parseDeckMode(mode);
    this.dirty = true;
    AsyncStorage.setItem(DECK_MODE_KEY, this.cache).catch(() => {});
  }
}

/** App-wide instance used by the NowPlaying deck. */
export const deckModeStore = new DeckModeStore();
