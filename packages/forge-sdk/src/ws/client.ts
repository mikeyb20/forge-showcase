import { backoffDelay, type BackoffOptions } from '../core/reconnection.ts';

export const WS_READY_STATE = {
  CONNECTING: 0,
  OPEN: 1,
  CLOSING: 2,
  CLOSED: 3,
} as const;

export interface WebSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: { code?: number } | unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

/**
 * Opens a socket. `protocols` must be passed on to the WebSocket constructor:
 * it carries the access token (see {@link wsAuthProtocols}).
 */
export type WebSocketFactory = (url: string, protocols: string[]) => WebSocketLike;

/** Subprotocol the server answers with. */
export const WS_PROTOCOL = 'forge.v1';
/** Prefix of the subprotocol that carries the access token. */
export const WS_AUTH_PROTOCOL_PREFIX = 'forge.auth.';

/**
 * Subprotocols for the /ws handshake: the token rides in Sec-WebSocket-Protocol,
 * never in the URL, so proxy access logs don't keep it (public-Forge N2).
 */
/** Close code the server sends when the socket's token expired (refresh, then reconnect). */
export const WS_CLOSE_AUTH_EXPIRED = 4001;

export function wsAuthProtocols(token: string): string[] {
  return [WS_PROTOCOL, WS_AUTH_PROTOCOL_PREFIX + token];
}

export interface WSClientLogger {
  debug: (msg: string, ctx?: unknown) => void;
  info: (msg: string, ctx?: unknown) => void;
  warn: (msg: string, ctx?: unknown) => void;
  error: (msg: string, ctx?: unknown) => void;
}

export type MessageHandler = (data: Record<string, unknown>) => void;
export type StateChangeHandler = (connected: boolean) => void;

export interface WSClientOptions {
  wsUrl: string;
  getToken: () => string | null;
  webSocketFactory: WebSocketFactory;
  refreshToken?: () => Promise<boolean>;
  logger?: WSClientLogger;
  heartbeatMs?: number;
  heartbeatMessage?: Record<string, unknown>;
  backoff?: BackoffOptions;
  refreshEveryNAttempts?: number;
  normalCloseCode?: number;
}

const NOOP_LOGGER: WSClientLogger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

const DEFAULT_HEARTBEAT_MS = 30_000;
const DEFAULT_HEARTBEAT_MESSAGE: Record<string, unknown> = { type: 'presence:heartbeat' };
const DEFAULT_REFRESH_EVERY = 3;
const DEFAULT_NORMAL_CLOSE = 1000;

type TimerHandle = ReturnType<typeof setTimeout>;
type IntervalHandle = ReturnType<typeof setInterval>;

export class WSClient {
  private readonly opts: WSClientOptions;
  private readonly logger: WSClientLogger;
  private ws: WebSocketLike | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: TimerHandle | null = null;
  private heartbeatTimer: IntervalHandle | null = null;
  private closedByUser = false;
  private connecting = false;
  private readonly handlers: Map<string, Set<MessageHandler>> = new Map();
  private readonly stateHandlers: Set<StateChangeHandler> = new Set();

  constructor(opts: WSClientOptions) {
    this.opts = opts;
    this.logger = opts.logger ?? NOOP_LOGGER;
  }

  connect(): void {
    if (this.connecting) return;
    if (this.ws) {
      const s = this.ws.readyState;
      if (s === WS_READY_STATE.CONNECTING || s === WS_READY_STATE.OPEN) return;
    }
    this.closedByUser = false;
    this.connecting = true;
    void this.doConnect();
  }

  private async doConnect(): Promise<void> {
    try {
      let token = this.opts.getToken();
      if (!token) {
        if (this.opts.refreshToken) {
          const ok = await this.opts.refreshToken();
          if (this.closedByUser) return;
          if (!ok) {
            this.scheduleReconnect();
            return;
          }
          token = this.opts.getToken();
        }
        if (!token) {
          this.scheduleReconnect();
          return;
        }
      }

      const refreshEvery = this.opts.refreshEveryNAttempts ?? DEFAULT_REFRESH_EVERY;
      if (
        this.reconnectAttempt > 0 &&
        refreshEvery > 0 &&
        this.reconnectAttempt % refreshEvery === 0 &&
        this.opts.refreshToken
      ) {
        const prev = token;
        const ok = await this.opts.refreshToken();
        if (this.closedByUser) return;
        if (ok) {
          const fresh = this.opts.getToken();
          if (fresh && fresh !== prev) {
            this.reconnectAttempt = 0;
            token = fresh;
          }
        }
      }

      if (this.closedByUser) return;

      const ws = this.opts.webSocketFactory(this.opts.wsUrl, wsAuthProtocols(token));
      this.ws = ws;
      ws.onopen = () => this.handleOpen(ws);
      ws.onclose = (ev: unknown) => this.handleClose(ws, ev);
      ws.onmessage = (ev: { data: unknown }) => this.handleMessage(ev);
      ws.onerror = () => this.logger.warn('WSClient: ws error');
    } finally {
      this.connecting = false;
    }
  }

  private handleOpen(ws: WebSocketLike): void {
    if (this.ws !== ws) return;
    this.logger.info('WSClient: connected');
    this.reconnectAttempt = 0;
    this.notifyState(true);
    const hbMs = this.opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    if (hbMs > 0) {
      const msg = JSON.stringify(this.opts.heartbeatMessage ?? DEFAULT_HEARTBEAT_MESSAGE);
      this.heartbeatTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WS_READY_STATE.OPEN) {
          this.ws.send(msg);
        }
      }, hbMs);
    }
  }

  private async reconnectWithFreshToken(): Promise<void> {
    if (this.opts.refreshToken) {
      const ok = await this.opts.refreshToken();
      if (this.closedByUser) return;
      if (!ok) {
        this.scheduleReconnect();
        return;
      }
    }
    this.reconnectAttempt = 0;
    this.connect();
  }

  private handleClose(ws: WebSocketLike, ev: unknown): void {
    if (this.ws !== ws) return;
    const code = (ev as { code?: number } | undefined)?.code;
    this.logger.info(`WSClient: closed code=${code ?? 'n/a'}`);
    this.clearHeartbeat();
    this.ws = null;
    this.notifyState(false);
    if (this.closedByUser) return;
    const normal = this.opts.normalCloseCode ?? DEFAULT_NORMAL_CLOSE;
    if (code === normal) return;
    if (code === WS_CLOSE_AUTH_EXPIRED) {
      // The server closes a socket when the token it opened with runs out (audit
      // A-17). Not a failure: get a fresh token and reconnect right away.
      void this.reconnectWithFreshToken();
      return;
    }
    this.scheduleReconnect();
  }

  private handleMessage(ev: { data: unknown }): void {
    let obj: Record<string, unknown>;
    try {
      const text = typeof ev.data === 'string' ? ev.data : String(ev.data);
      obj = JSON.parse(text) as Record<string, unknown>;
    } catch (err) {
      this.logger.warn('WSClient: message parse error', err);
      return;
    }
    const type = obj['type'];
    if (typeof type !== 'string') return;
    const set = this.handlers.get(type);
    if (!set) return;
    for (const h of set) {
      try {
        h(obj);
      } catch (err) {
        this.logger.error('WSClient: handler threw', err);
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.closedByUser) return;
    const delay = backoffDelay(this.reconnectAttempt, this.opts.backoff);
    this.reconnectAttempt++;
    this.logger.debug(`WSClient: reconnect in ${Math.round(delay)}ms (attempt ${this.reconnectAttempt})`);
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  close(): void {
    this.closedByUser = true;
    this.clearReconnectTimer();
    this.clearHeartbeat();
    if (this.ws) {
      const s = this.ws.readyState;
      if (s === WS_READY_STATE.CONNECTING || s === WS_READY_STATE.OPEN) {
        try {
          this.ws.close(this.opts.normalCloseCode ?? DEFAULT_NORMAL_CLOSE, 'client');
        } catch {
          // ignore
        }
      }
      this.ws = null;
    }
    this.notifyState(false);
  }

  send(msg: object): boolean {
    if (!this.ws || this.ws.readyState !== WS_READY_STATE.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  subscribe(type: string, handler: MessageHandler): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    return () => {
      const s = this.handlers.get(type);
      if (!s) return;
      s.delete(handler);
      if (s.size === 0) this.handlers.delete(type);
    };
  }

  isConnected(): boolean {
    return !!this.ws && this.ws.readyState === WS_READY_STATE.OPEN;
  }

  onStateChange(handler: StateChangeHandler): () => void {
    this.stateHandlers.add(handler);
    return () => {
      this.stateHandlers.delete(handler);
    };
  }

  private notifyState(connected: boolean): void {
    for (const h of this.stateHandlers) {
      try {
        h(connected);
      } catch (err) {
        this.logger.error('WSClient: state handler threw', err);
      }
    }
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
