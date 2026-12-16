export type ConnectionStatus = 'online' | 'reconnecting' | 'offline';

export interface DeriveConnectionStatusOpts {
  yellowAfterMs?: number;
  redAfterMs?: number;
}

export const DEFAULT_YELLOW_AFTER_MS = 3_000;
export const DEFAULT_RED_AFTER_MS = 10_000;

export function deriveConnectionStatus(
  isConnected: boolean,
  disconnectedSinceMs: number | null,
  nowMs: number,
  opts?: DeriveConnectionStatusOpts,
): ConnectionStatus {
  if (isConnected) return 'online';
  if (disconnectedSinceMs === null) return 'online';
  const yellow = opts?.yellowAfterMs ?? DEFAULT_YELLOW_AFTER_MS;
  const red = opts?.redAfterMs ?? DEFAULT_RED_AFTER_MS;
  const elapsed = nowMs - disconnectedSinceMs;
  if (elapsed >= red) return 'offline';
  if (elapsed >= yellow) return 'reconnecting';
  return 'online';
}
