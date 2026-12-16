import { createContext, useCallback, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { validatePresenceList, validatePresenceUpdate } from '@forge/sdk';
import { useWebSocket } from './useWebSocket.ts';

export interface PresenceContextValue {
  onlineUsers: Map<number, string>;
  isOnline: (userId: number) => boolean;
}

// eslint-disable-next-line react-refresh/only-export-components
export const PresenceContext = createContext<PresenceContextValue | null>(null);

const EMPTY_PRESENCE: Map<number, string> = new Map();

export interface PresenceProviderProps {
  children: ReactNode;
}

export function PresenceProvider({ children }: PresenceProviderProps) {
  const { subscribe, isConnected } = useWebSocket();
  const [rawOnlineUsers, setRawOnlineUsers] = useState<Map<number, string>>(new Map());

  useEffect(() => {
    const unsubs: Array<() => void> = [];

    unsubs.push(
      subscribe('presence:list', (data) => {
        const parsed = validatePresenceList(data);
        if (!parsed) return;
        const map = new Map<number, string>();
        for (const u of parsed.users) {
          map.set(u.userId, u.username);
        }
        setRawOnlineUsers(map);
      }),
    );

    unsubs.push(
      subscribe('presence:update', (data) => {
        const parsed = validatePresenceUpdate(data);
        if (!parsed) return;
        const { userId, username, status } = parsed;
        setRawOnlineUsers((prev) => {
          const next = new Map(prev);
          if (status === 'online') {
            next.set(userId, username);
          } else {
            next.delete(userId);
          }
          return next;
        });
      }),
    );

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [subscribe]);

  const onlineUsers = useMemo(
    () => (isConnected ? rawOnlineUsers : EMPTY_PRESENCE),
    [isConnected, rawOnlineUsers],
  );

  const isOnline = useCallback((userId: number) => onlineUsers.has(userId), [onlineUsers]);

  const value: PresenceContextValue = useMemo(
    () => ({ onlineUsers, isOnline }),
    [onlineUsers, isOnline],
  );

  return <PresenceContext value={value}>{children}</PresenceContext>;
}
