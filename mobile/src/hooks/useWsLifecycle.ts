import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { getApiClient } from '@forge/sdk';
import {
  type AppPhase,
  DEFAULT_GRACE_MS,
  INITIAL_WS_LIFECYCLE,
  onBackground,
  onForeground,
  onGraceExpired,
} from '../state/wsLifecycle.ts';

export interface UseWsLifecycleOpts {
  graceMs?: number;
  ensureFreshToken?: () => Promise<unknown>;
}

export function useWsLifecycle(opts?: UseWsLifecycleOpts): { wsEnabled: boolean } {
  const graceMs = opts?.graceMs ?? DEFAULT_GRACE_MS;

  const ensureFresh = useCallback(
    () => (opts?.ensureFreshToken ?? (() => getApiClient().ensureFreshToken()))(),
    [opts?.ensureFreshToken],
  );

  const [state, setState] = useState(INITIAL_WS_LIFECYCLE);
  const phaseRef = useRef<AppPhase>(INITIAL_WS_LIFECYCLE.phase);
  const graceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    phaseRef.current = state.phase;
  }, [state.phase]);

  useEffect(() => {
    const handleChange = async (next: AppStateStatus) => {
      if (next === 'background' || next === 'inactive') {
        if (graceTimerRef.current !== null) clearTimeout(graceTimerRef.current);
        const armedAt = Date.now();
        setState((prev) => onBackground(prev, armedAt, graceMs));
        graceTimerRef.current = setTimeout(() => {
          graceTimerRef.current = null;
          setState((prev) => onGraceExpired(prev));
        }, graceMs);
        return;
      }

      if (next === 'active') {
        if (graceTimerRef.current !== null) {
          clearTimeout(graceTimerRef.current);
          graceTimerRef.current = null;
        }
        const wasClosedByGrace = phaseRef.current === 'background-closed';
        if (wasClosedByGrace) {
          try {
            await ensureFresh();
          } catch (e) {
            // Best-effort refresh: WSClient's per-attempt retry-with-refresh is the safety net.
            console.warn('[useWsLifecycle] ensureFreshToken failed', e);
          }
        }
        setState(onForeground);
      }
    };

    const sub = AppState.addEventListener('change', handleChange);
    return () => {
      sub.remove();
      if (graceTimerRef.current !== null) {
        clearTimeout(graceTimerRef.current);
        graceTimerRef.current = null;
      }
    };
  }, [graceMs, ensureFresh]);

  return { wsEnabled: state.wsEnabled };
}
