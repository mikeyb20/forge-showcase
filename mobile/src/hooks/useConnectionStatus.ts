import { useEffect, useState } from 'react';
import { useWebSocket } from '@forge/sdk-react';
import {
  type ConnectionStatus,
  type DeriveConnectionStatusOpts,
  DEFAULT_RED_AFTER_MS,
  DEFAULT_YELLOW_AFTER_MS,
  deriveConnectionStatus,
} from '../state/connectionStatus.ts';

export function useConnectionStatus(opts?: DeriveConnectionStatusOpts): ConnectionStatus {
  const { isConnected } = useWebSocket();
  const [disconnectedSinceMs, setDisconnectedSinceMs] = useState<number | null>(null);
  const [, setTickMs] = useState(() => Date.now());

  useEffect(() => {
    if (isConnected) {
      setDisconnectedSinceMs(null);
    } else {
      setDisconnectedSinceMs((prev) => (prev === null ? Date.now() : prev));
    }
  }, [isConnected]);

  useEffect(() => {
    if (disconnectedSinceMs === null) return;
    const yellow = opts?.yellowAfterMs ?? DEFAULT_YELLOW_AFTER_MS;
    const red = opts?.redAfterMs ?? DEFAULT_RED_AFTER_MS;
    const elapsed = Date.now() - disconnectedSinceMs;
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (elapsed < yellow) {
      timers.push(setTimeout(() => setTickMs(Date.now()), yellow - elapsed));
    }
    if (elapsed < red) {
      timers.push(setTimeout(() => setTickMs(Date.now()), red - elapsed));
    }
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, [disconnectedSinceMs, opts?.yellowAfterMs, opts?.redAfterMs]);

  return deriveConnectionStatus(isConnected, disconnectedSinceMs, Date.now(), opts);
}
