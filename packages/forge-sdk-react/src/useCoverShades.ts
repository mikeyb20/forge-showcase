import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { coversApi, type CoverType } from '@forge/sdk';

export interface CoverShades {
  /** key -> saved shade 0-11. A key not loaded yet is missing (CoverTile then shows shade 0). */
  shades: Record<string, number>;
  /** The user's repick: shows at once everywhere, saves it, and puts the old shade back if the save fails. */
  setShade: (key: string, shade: number) => void;
}

// One cache for the whole app, per cover type, so a list and a detail screen show the same
// shade and a repick shows everywhere at once. Plain React + coversApi: works on web and phone.
type Store = { shades: Record<string, number>; asked: Set<string> };
const stores = new Map<CoverType, Store>();
const listeners = new Set<() => void>();
let generation = 0;

function store(type: CoverType): Store {
  let s = stores.get(type);
  if (!s) {
    s = { shades: {}, asked: new Set() };
    stores.set(type, s);
  }
  return s;
}

function emit() {
  for (const l of listeners) l();
}

function write(type: CoverType, patch: Record<string, number | undefined>) {
  const s = store(type);
  const next = { ...s.shades };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) delete next[k];
    else next[k] = v;
  }
  s.shades = next; // new object, so useSyncExternalStore sees the change
  emit();
}

/** Forget every loaded shade (call on sign-out / user switch, so one user's shades never show for another). */
export function resetCoverShades(): void {
  stores.clear();
  generation++;
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/**
 * Saved placeholder-cover shades (fix item 54) for the items on screen, for web and phone
 * lists of projects, albums, playlists and folders. Keys come from coverKey. Only keys not
 * asked for before are fetched (the server gives an unseen key its least-used shade and saves
 * it); a failed fetch leaves the tiles on shade 0 and lets a later render ask again.
 */
export function useCoverShades(type: CoverType, keys: readonly string[]): CoverShades {
  const shades = useSyncExternalStore(
    subscribe,
    () => store(type).shades,
    () => store(type).shades,
  );
  // A stable string so a re-render with the same keys does nothing.
  const keyList = useMemo(() => Array.from(new Set(keys)).sort().join(','), [keys]);

  useEffect(() => {
    if (!keyList) return;
    const s = store(type);
    const wanted = keyList.split(',').filter((k) => !s.asked.has(k));
    if (wanted.length === 0) return;
    for (const k of wanted) s.asked.add(k);
    const gen = generation;
    coversApi
      .shades(type, wanted)
      .then((got) => {
        if (gen === generation) write(type, got);
      })
      .catch(() => {
        if (gen !== generation) return;
        for (const k of wanted) store(type).asked.delete(k);
      });
  }, [type, keyList]);

  const setShade = useCallback(
    (key: string, shade: number) => {
      const before = store(type).shades[key];
      const gen = generation;
      write(type, { [key]: shade });
      coversApi.setShade(type, key, shade).catch(() => {
        if (gen === generation && store(type).shades[key] === shade) write(type, { [key]: before });
      });
    },
    [type],
  );

  return { shades, setShade };
}
