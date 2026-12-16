import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage, gamesApi, pendingGameRequests, type GameBuilds } from '@forge/sdk';

/** While a request waits on the build service, the panel asks again this often. */
export const GAME_BUILDS_POLL_MS = 15 * 1000;

export type GameBuildAction =
  | { kind: 'rebuild' }
  | { kind: 'make-live'; commit: string }
  | { kind: 'rollback' };

export interface GameBuildsState {
  builds: GameBuilds | null;
  loading: boolean;
  error: string | null;
  /** The action being sent, so its button can show it is busy. */
  busy: GameBuildAction['kind'] | null;
  /** What went wrong with the last action (e.g. "already waiting"), or null. */
  actionError: string | null;
  run: (action: GameBuildAction) => Promise<void>;
  refresh: () => void;
}

/**
 * Admin builds panel data (fix item 80, G4): live, waiting and kept builds, the last build's
 * log, and pending requests. Asks again every 15 s while a request waits on the build
 * service, so the panel shows when it is done. enabled = false (not an admin) asks nothing.
 */
export function useGameBuilds(slug: string | null, enabled: boolean): GameBuildsState {
  const [builds, setBuilds] = useState<GameBuilds | null>(null);
  const [loading, setLoading] = useState(enabled && !!slug);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<GameBuildAction['kind'] | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled || !slug) {
      setBuilds(null);
      setLoading(false);
      return undefined;
    }
    let active = true;
    setLoading(true);
    gamesApi
      .builds(slug)
      .then((b) => {
        if (!active) return;
        setBuilds(b);
        setError(null);
      })
      .catch((e: unknown) => {
        if (active) setError(errorMessage(e, "Couldn't load the builds"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug, enabled, attempt]);

  const waiting = builds ? pendingGameRequests(builds).length > 0 : false;
  useEffect(() => {
    if (!waiting) return undefined;
    const t = setTimeout(() => setAttempt((n) => n + 1), GAME_BUILDS_POLL_MS);
    return () => clearTimeout(t);
  }, [waiting, builds]);

  const refresh = useCallback(() => setAttempt((n) => n + 1), []);

  const run = useCallback(
    async (action: GameBuildAction) => {
      if (!slug) return;
      setBusy(action.kind);
      setActionError(null);
      try {
        if (action.kind === 'rebuild') await gamesApi.rebuild(slug);
        else if (action.kind === 'make-live') await gamesApi.makeLive(slug, action.commit);
        else await gamesApi.rollback(slug);
      } catch (e) {
        if (live.current) setActionError(errorMessage(e, "Couldn't send that to the build service"));
      } finally {
        if (live.current) {
          setBusy(null);
          setAttempt((n) => n + 1);
        }
      }
    },
    [slug],
  );

  return { builds, loading, error, busy, actionError, run, refresh };
}
