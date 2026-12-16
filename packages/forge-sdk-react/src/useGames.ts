import { useCallback, useEffect, useState } from 'react';
import { errorMessage, gameForProject, gamesApi, type Game } from '@forge/sdk';

/** How long one games list serves every caller before it is asked again. */
export const GAMES_CACHE_MS = 60 * 1000;

interface Cache {
  games: Game[] | null;
  error: string | null;
  at: number;
  inflight: Promise<void> | null;
}

let cache: Cache = { games: null, error: null, at: 0, inflight: null };
const listeners = new Set<() => void>();

function notify(): void {
  for (const l of listeners) l();
}

function load(force: boolean): Promise<void> {
  if (cache.inflight) return cache.inflight;
  if (!force && cache.games && Date.now() - cache.at < GAMES_CACHE_MS) return Promise.resolve();
  const p = gamesApi
    .list()
    .then((games) => {
      cache = { games, error: null, at: Date.now(), inflight: null };
    })
    .catch((e: unknown) => {
      // Keep the last good list; a failed refresh only sets the error.
      cache = { ...cache, error: errorMessage(e, "Couldn't load the games"), at: Date.now(), inflight: null };
    })
    .finally(notify);
  cache = { ...cache, inflight: p };
  return p;
}

/** Forget the cached games list (sign-out, tests). */
export function resetGames(): void {
  cache = { games: null, error: null, at: 0, inflight: null };
  notify();
}

export interface GamesState {
  /** Every game; empty while loading or when the list failed. */
  games: Game[];
  loading: boolean;
  error: string | null;
  /** The game built from a project's repo (matched by repo name), or null. */
  gameFor: (githubUrl: string | null | undefined) => Game | null;
  /** Ask the server again now (after a rebuild, make-live or rollback). */
  refresh: () => Promise<void>;
}

/**
 * The games list (fix item 80), shared by every caller: one request a minute however many
 * project rows ask. Pass enabled = false (signed out) to ask nothing.
 */
export function useGames(enabled = true): GamesState {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!enabled) return undefined;
    const l = () => setTick((n) => n + 1);
    listeners.add(l);
    void load(false);
    return () => {
      listeners.delete(l);
    };
  }, [enabled]);

  const list = cache.games;
  const gameFor = useCallback(
    (githubUrl: string | null | undefined) => gameForProject(list ?? [], githubUrl),
    [list],
  );
  const refresh = useCallback(() => load(true), []);

  if (!enabled) return { games: [], loading: false, error: null, gameFor: () => null, refresh };
  return {
    games: cache.games ?? [],
    loading: cache.games === null && cache.error === null,
    error: cache.error,
    gameFor,
    refresh,
  };
}

/** The game for one project's repo, or null (no game, still loading, or list failed). */
export function useGameForProject(githubUrl: string | null | undefined, enabled = true): Game | null {
  const { gameFor } = useGames(enabled && !!githubUrl);
  return gameFor(githubUrl);
}
