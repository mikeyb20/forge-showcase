export type AppPhase = 'foreground' | 'background-grace' | 'background-closed';

export interface WsLifecycleState {
  phase: AppPhase;
  wsEnabled: boolean;
  graceDeadlineMs: number | null;
}

export const DEFAULT_GRACE_MS = 30_000;

export const INITIAL_WS_LIFECYCLE: WsLifecycleState = {
  phase: 'foreground',
  wsEnabled: true,
  graceDeadlineMs: null,
};

export function onBackground(
  state: WsLifecycleState,
  nowMs: number,
  graceMs: number = DEFAULT_GRACE_MS,
): WsLifecycleState {
  if (state.phase !== 'foreground') return state;
  return {
    phase: 'background-grace',
    wsEnabled: true,
    graceDeadlineMs: nowMs + graceMs,
  };
}

export function onForeground(_state: WsLifecycleState): WsLifecycleState {
  return {
    phase: 'foreground',
    wsEnabled: true,
    graceDeadlineMs: null,
  };
}

export function onGraceExpired(state: WsLifecycleState): WsLifecycleState {
  if (state.phase !== 'background-grace') return state;
  return {
    phase: 'background-closed',
    wsEnabled: false,
    graceDeadlineMs: null,
  };
}
