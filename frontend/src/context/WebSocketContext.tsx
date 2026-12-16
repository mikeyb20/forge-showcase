import { useEffect } from 'react';
import type { ReactNode } from 'react';
import type { WebSocketLike } from '@forge/sdk';
import { WebSocketProvider as SdkWsProvider, useWebSocket } from '@forge/sdk-react';
import { useAuth } from '../hooks/useAuth.ts';
import { logger } from '../utils/logger.ts';

const wsLogger = {
  debug: (msg: string, ctx?: unknown) => logger.debug('ws', msg, ctx),
  info: (msg: string, ctx?: unknown) => logger.info('ws', msg, ctx),
  warn: (msg: string, ctx?: unknown) => logger.warn('ws', msg, ctx),
  error: (msg: string, ctx?: unknown) => logger.error('ws', msg, ctx),
};

function computeWsUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

// The access token rides in the subprotocol list (SDK wsAuthProtocols), not the URL.
const webSocketFactory = (url: string, protocols: string[]): WebSocketLike =>
  new WebSocket(url, protocols) as unknown as WebSocketLike;

function PresenceRequester() {
  const { isConnected, send } = useWebSocket();
  useEffect(() => {
    if (isConnected) send({ type: 'presence:request' });
  }, [isConnected, send]);
  return null;
}

export function WebSocketProvider({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth();
  return (
    <SdkWsProvider
      wsUrl={computeWsUrl()}
      webSocketFactory={webSocketFactory}
      enabled={isAuthenticated}
      closeDelayMs={50}
      logger={wsLogger}
    >
      <PresenceRequester />
      {children}
    </SdkWsProvider>
  );
}
