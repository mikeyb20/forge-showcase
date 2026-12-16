import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  WSClient,
  WS_AUTH_PROTOCOL_PREFIX,
  WS_PROTOCOL,
  WS_READY_STATE,
  wsAuthProtocols,
  type WebSocketLike,
} from './client.ts';

class MockWebSocket implements WebSocketLike {
  static instances: MockWebSocket[] = [];
  static reset(): void {
    MockWebSocket.instances = [];
  }

  readyState: number = WS_READY_STATE.CONNECTING;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: { code?: number } | unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  readonly url: string;
  readonly protocols: string[];
  readonly sent: string[] = [];
  readonly closeCalls: Array<{ code?: number | undefined; reason?: string | undefined }> = [];

  constructor(url: string, protocols: string[] = []) {
    this.url = url;
    this.protocols = protocols;
    MockWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = WS_READY_STATE.CLOSED;
    this.closeCalls.push({ code, reason });
  }

  simulateOpen(): void {
    this.readyState = WS_READY_STATE.OPEN;
    this.onopen?.(undefined);
  }

  simulateMessage(data: unknown): void {
    const text = typeof data === 'string' ? data : JSON.stringify(data);
    this.onmessage?.({ data: text });
  }

  simulateClose(code = 1006): void {
    this.readyState = WS_READY_STATE.CLOSED;
    this.onclose?.({ code });
  }

  simulateError(): void {
    this.onerror?.(undefined);
  }
}

function makeClient(
  overrides: Partial<ConstructorParameters<typeof WSClient>[0]> = {},
): WSClient {
  return new WSClient({
    wsUrl: 'ws://localhost/ws',
    getToken: () => 'token-a',
    webSocketFactory: (url, protocols) => new MockWebSocket(url, protocols),
    backoff: { baseMs: 1000, maxMs: 30000, jitter: 0, rng: () => 0 },
    heartbeatMs: 30_000,
    ...overrides,
  });
}

async function flush(): Promise<void> {
  // Drain the microtask queue under fake timers.
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  MockWebSocket.reset();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('WSClient connect', () => {
  test('sends the token as a subprotocol, never in the URL (N2)', async () => {
    const client = makeClient();
    client.connect();
    await flush();
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0]!.url).toBe('ws://localhost/ws');
    expect(MockWebSocket.instances[0]!.protocols).toEqual(['forge.v1', 'forge.auth.token-a']);
    client.close();
  });

  test('wsAuthProtocols puts forge.v1 first', () => {
    expect(wsAuthProtocols('abc.def-ghi_j')).toEqual([WS_PROTOCOL, `${WS_AUTH_PROTOCOL_PREFIX}abc.def-ghi_j`]);
  });

  test('no duplicate connect when already connecting', async () => {
    const client = makeClient();
    client.connect();
    client.connect();
    await flush();
    expect(MockWebSocket.instances).toHaveLength(1);
    client.close();
  });

  test('no duplicate connect when already open', async () => {
    const client = makeClient();
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    client.connect();
    expect(MockWebSocket.instances).toHaveLength(1);
    client.close();
  });
});

describe('WSClient state changes', () => {
  test('fires true on open, false on close', async () => {
    const client = makeClient();
    const events: boolean[] = [];
    client.onStateChange((b) => events.push(b));
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateClose(1006);
    expect(events).toEqual([true, false]);
    client.close();
  });

  test('isConnected reflects readyState', async () => {
    const client = makeClient();
    client.connect();
    await flush();
    expect(client.isConnected()).toBe(false);
    MockWebSocket.instances[0]!.simulateOpen();
    expect(client.isConnected()).toBe(true);
    MockWebSocket.instances[0]!.simulateClose();
    expect(client.isConnected()).toBe(false);
    client.close();
  });
});

describe('WSClient send', () => {
  test('returns false when not open', async () => {
    const client = makeClient();
    expect(client.send({ type: 'x' })).toBe(false);
    client.connect();
    await flush();
    expect(client.send({ type: 'x' })).toBe(false);
    MockWebSocket.instances[0]!.simulateOpen();
    expect(client.send({ type: 'x' })).toBe(true);
    expect(MockWebSocket.instances[0]!.sent).toContain('{"type":"x"}');
    client.close();
  });
});

describe('WSClient subscribe', () => {
  test('fanout delivers only to matching type', async () => {
    const client = makeClient();
    const msgA: Record<string, unknown>[] = [];
    const msgB: Record<string, unknown>[] = [];
    const ack: Record<string, unknown>[] = [];
    client.subscribe('chat:msg', (d) => msgA.push(d));
    client.subscribe('chat:msg', (d) => msgB.push(d));
    client.subscribe('chat:ack', (d) => ack.push(d));
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateMessage({ type: 'chat:msg', body: 'hi' });
    expect(msgA).toHaveLength(1);
    expect(msgB).toHaveLength(1);
    expect(ack).toHaveLength(0);
    client.close();
  });

  test('unsubscribe removes handler', async () => {
    const client = makeClient();
    const seen: Record<string, unknown>[] = [];
    const unsub = client.subscribe('t', (d) => seen.push(d));
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateMessage({ type: 't', n: 1 });
    unsub();
    MockWebSocket.instances[0]!.simulateMessage({ type: 't', n: 2 });
    expect(seen).toHaveLength(1);
    client.close();
  });

  test('ignores messages without string type', async () => {
    const client = makeClient();
    const seen: Record<string, unknown>[] = [];
    client.subscribe('t', (d) => seen.push(d));
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateMessage({ body: 'no type' });
    MockWebSocket.instances[0]!.simulateMessage('not json at all');
    expect(seen).toHaveLength(0);
    client.close();
  });

  test('handler that throws does not break other handlers', async () => {
    const client = makeClient({ logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } });
    const seen: number[] = [];
    client.subscribe('t', () => { throw new Error('boom'); });
    client.subscribe('t', () => { seen.push(1); });
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateMessage({ type: 't' });
    expect(seen).toEqual([1]);
    client.close();
  });
});

describe('WSClient heartbeat', () => {
  test('sends heartbeatMessage on interval after open', async () => {
    const client = makeClient({ heartbeatMs: 30_000 });
    client.connect();
    await flush();
    const ws = MockWebSocket.instances[0]!;
    ws.simulateOpen();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ws.sent).toContain('{"type":"presence:heartbeat"}');
    await vi.advanceTimersByTimeAsync(30_000);
    const heartbeats = ws.sent.filter((s) => s === '{"type":"presence:heartbeat"}');
    expect(heartbeats).toHaveLength(2);
    client.close();
  });

  test('heartbeatMs=0 disables heartbeat', async () => {
    const client = makeClient({ heartbeatMs: 0 });
    client.connect();
    await flush();
    const ws = MockWebSocket.instances[0]!;
    ws.simulateOpen();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ws.sent).toHaveLength(0);
    client.close();
  });

  test('heartbeat stops after close', async () => {
    const client = makeClient({ heartbeatMs: 30_000 });
    client.connect();
    await flush();
    const ws = MockWebSocket.instances[0]!;
    ws.simulateOpen();
    ws.simulateClose(1006);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ws.sent).toHaveLength(0);
    client.close();
  });
});

describe('WSClient reconnect', () => {
  test('schedules reconnect on abnormal close', async () => {
    const client = makeClient();
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateClose(1006);
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
    expect(MockWebSocket.instances).toHaveLength(2);
    client.close();
  });

  test('does not reconnect on normal close code', async () => {
    const client = makeClient();
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateClose(1000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    client.close();
  });

  test('close() prevents any pending reconnect', async () => {
    const client = makeClient();
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateClose(1006);
    client.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  test('reconnectAttempt resets on successful open', async () => {
    const client = makeClient();
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateClose(1006);
    await vi.advanceTimersByTimeAsync(1000); // attempt 0 delay
    await flush();
    MockWebSocket.instances[1]!.simulateOpen();
    MockWebSocket.instances[1]!.simulateClose(1006);
    // After successful open, reconnectAttempt resets to 0 → next close also uses 1000ms.
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
    expect(MockWebSocket.instances).toHaveLength(3);
    client.close();
  });
});

describe('WSClient token handling', () => {
  test('missing token triggers refreshToken, then retries with new token', async () => {
    let token: string | null = null;
    const refreshToken = vi.fn(async () => {
      token = 'fresh-token';
      return true;
    });
    const client = makeClient({
      getToken: () => token,
      refreshToken,
    });
    client.connect();
    await flush();
    await flush();
    expect(refreshToken).toHaveBeenCalled();
    // After refresh succeeds, the client schedules a reconnect (no token path goes through scheduleReconnect)
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0]!.protocols).toContain('forge.auth.fresh-token');
    client.close();
  });

  test('every Nth failed attempt refreshes token', async () => {
    let token = 'old';
    const refreshToken = vi.fn(async () => {
      token = 'new';
      return true;
    });
    const client = makeClient({
      getToken: () => token,
      refreshToken,
      refreshEveryNAttempts: 3,
    });
    client.connect();
    await flush();
    // Fail 3 times without a successful open (so reconnectAttempt climbs).
    // After close i, scheduleReconnect computes backoffDelay(reconnectAttempt=i) = 1000*2^i,
    // then increments attempt. Advance that delay, and a new ws appears.
    for (let i = 0; i < 3; i++) {
      MockWebSocket.instances[i]!.simulateClose(1006);
      await vi.advanceTimersByTimeAsync(1000 * Math.pow(2, i));
      await flush();
    }
    // On the 4th connect, reconnectAttempt === 3 → refresh triggered.
    expect(refreshToken).toHaveBeenCalled();
    expect(MockWebSocket.instances[3]!.protocols).toContain('forge.auth.new');
    client.close();
  });

  test('refreshToken returning false schedules another reconnect (does not hang)', async () => {
    const refreshToken = vi.fn(async () => false);
    const client = makeClient({
      getToken: () => null,
      refreshToken,
    });
    client.connect();
    await flush();
    await flush();
    expect(MockWebSocket.instances).toHaveLength(0);
    // A reconnect is scheduled; after delay refreshToken is called again
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
    await flush();
    expect(refreshToken.mock.calls.length).toBeGreaterThanOrEqual(2);
    client.close();
  });
});

describe('WSClient subscriptions across reconnect', () => {
  test('subscribe persists through a reconnect cycle', async () => {
    const client = makeClient();
    const seen: Record<string, unknown>[] = [];
    client.subscribe('t', (d) => seen.push(d));
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateClose(1006);
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
    MockWebSocket.instances[1]!.simulateOpen();
    MockWebSocket.instances[1]!.simulateMessage({ type: 't', v: 1 });
    expect(seen).toEqual([{ type: 't', v: 1 }]);
    client.close();
  });
});

describe('WSClient token expiry close (audit A-17)', () => {
  test('close 4001 refreshes the token and reconnects at once with the new one', async () => {
    let token = 'old';
    const refreshToken = vi.fn(async () => {
      token = 'new';
      return true;
    });
    const client = makeClient({ getToken: () => token, refreshToken });
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateOpen();
    MockWebSocket.instances[0]!.simulateClose(4001);
    await flush();
    await flush();
    expect(refreshToken).toHaveBeenCalledTimes(1);
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(MockWebSocket.instances[1]!.protocols).toContain('forge.auth.new');
    client.close();
  });

  test('a failed refresh falls back to the normal backoff', async () => {
    const refreshToken = vi.fn(async () => false);
    const client = makeClient({ refreshToken });
    client.connect();
    await flush();
    MockWebSocket.instances[0]!.simulateClose(4001);
    await flush();
    expect(MockWebSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    await flush();
    expect(MockWebSocket.instances.length).toBeGreaterThanOrEqual(2);
    client.close();
  });
});
