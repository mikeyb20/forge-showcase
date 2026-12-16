import { useCallback, useEffect, useRef, useState } from 'react';
import { loadDeckSettings, saveDeckSettings, type DeckSettings } from './settings.ts';

/** How long settings must sit still before they are written to localStorage. */
export const DECK_SAVE_DEBOUNCE_MS = 250;

/**
 * Deck settings, persisted per browser under `forge_deck_settings`.
 *
 * State updates at once; the write to localStorage is debounced, because a
 * dragged slider fires on every tick and each write serialises the whole
 * object synchronously. A pending write is flushed on unmount and on
 * `pagehide`, so closing the tab or the deck never loses the last change.
 */
export function useDeckSettings(): [DeckSettings, (patch: Partial<DeckSettings>) => void] {
  const [settings, setSettings] = useState<DeckSettings>(() => loadDeckSettings());
  const pending = useRef<DeckSettings | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (pending.current) {
      saveDeckSettings(pending.current);
      pending.current = null;
    }
  }, []);

  const update = useCallback(
    (patch: Partial<DeckSettings>) => {
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        pending.current = next;
        return next;
      });
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(flush, DECK_SAVE_DEBOUNCE_MS);
    },
    [flush],
  );

  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  return [settings, update];
}
