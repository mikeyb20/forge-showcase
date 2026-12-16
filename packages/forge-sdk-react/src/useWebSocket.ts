import { useContext } from 'react';
import { WebSocketContext } from './WebSocketProvider.tsx';
import type { WebSocketContextValue } from './WebSocketProvider.tsx';

export type { WebSocketContextValue as UseWebSocketReturn };

export function useWebSocket(): WebSocketContextValue {
  const ctx = useContext(WebSocketContext);
  if (!ctx) throw new Error('useWebSocket must be used within WebSocketProvider');
  return ctx;
}
