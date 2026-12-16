import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type { ApiClient, WebSocketFactory, WSClientLogger } from '@forge/sdk';
import { getApiClient, WSClient } from '@forge/sdk';

export type MessageHandler = (data: Record<string, unknown>) => void;

export interface WebSocketContextValue {
  isConnected: boolean;
  subscribe: (type: string, handler: MessageHandler) => () => void;
  send: (message: object) => void;
}

export interface WebSocketProviderProps {
  wsUrl: string;
  webSocketFactory: WebSocketFactory;
  enabled?: boolean;
  client?: ApiClient;
  /**
   * Delay (ms) before closing the WebSocket on unmount. Web sets ~50ms to
   * survive React StrictMode's effect-cleanup-then-re-run in dev; mobile can
   * leave the default 0. If the provider remounts within the window with the
   * same wsUrl, the existing WSClient is reused and no reconnect occurs.
   */
  closeDelayMs?: number;
  logger?: WSClientLogger;
  children: ReactNode;
}

// eslint-disable-next-line react-refresh/only-export-components
export const WebSocketContext = createContext<WebSocketContextValue | null>(null);

export function WebSocketProvider({
  wsUrl,
  webSocketFactory,
  enabled = true,
  client: clientProp,
  closeDelayMs = 0,
  logger,
  children,
}: WebSocketProviderProps) {
  const [isConnected, setIsConnected] = useState(false);
  const clientRef = useRef<WSClient | null>(null);
  const pendingCloseRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (pendingCloseRef.current) {
      clearTimeout(pendingCloseRef.current);
      pendingCloseRef.current = undefined;
    }

    if (!enabled) return;

    if (clientRef.current) {
      return () => schedulePendingClose();
    }

    const apiClient = clientProp ?? getApiClient();
    const wsClient = new WSClient({
      wsUrl,
      getToken: () => apiClient.getAccessToken(),
      refreshToken: () => apiClient.refreshAccessToken(),
      webSocketFactory,
      ...(logger ? { logger } : {}),
    });
    clientRef.current = wsClient;

    const unsubState = wsClient.onStateChange((connected) => {
      setIsConnected(connected);
    });

    wsClient.connect();

    function schedulePendingClose() {
      if (closeDelayMs <= 0) {
        unsubState();
        clientRef.current?.close();
        clientRef.current = null;
        setIsConnected(false);
        return;
      }
      pendingCloseRef.current = setTimeout(() => {
        pendingCloseRef.current = undefined;
        unsubState();
        clientRef.current?.close();
        clientRef.current = null;
        setIsConnected(false);
      }, closeDelayMs);
    }

    return () => schedulePendingClose();
  }, [enabled, wsUrl, webSocketFactory, clientProp, closeDelayMs, logger]);

  const subscribe = useCallback((type: string, handler: MessageHandler) => {
    const c = clientRef.current;
    if (!c) return () => {};
    return c.subscribe(type, handler);
  }, []);

  const send = useCallback((message: object) => {
    clientRef.current?.send(message);
  }, []);

  const value: WebSocketContextValue = useMemo(
    () => ({ isConnected, subscribe, send }),
    [isConnected, subscribe, send],
  );

  return <WebSocketContext value={value}>{children}</WebSocketContext>;
}
