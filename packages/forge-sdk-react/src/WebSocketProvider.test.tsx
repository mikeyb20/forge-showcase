import { act, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { MessageHandler, StateChangeHandler, WebSocketFactory } from '@forge/sdk';

// ─── Mocks ─────────────────────────────────────────────

const mocks = vi.hoisted(() => {
  const instances: FakeWSClient[] = [];
  class FakeWSClient {
    opts: Record<string, unknown>;
    stateHandler: StateChangeHandler | null = null;
    connect = vi.fn<() => void>();
    close = vi.fn<() => void>();
    send = vi.fn<(m: object) => boolean>(() => true);
    subscribe = vi.fn<(type: string, h: MessageHandler) => () => void>(() => () => {});
    onStateChange = vi.fn<(h: StateChangeHandler) => () => void>((h) => {
      this.stateHandler = h;
      return () => { this.stateHandler = null; };
    });
    constructor(opts: Record<string, unknown>) {
      this.opts = opts;
      instances.push(this);
    }
    _simulate(connected: boolean) {
      this.stateHandler?.(connected);
    }
  }
  return {
    instances,
    FakeWSClient,
    client: {
      getAccessToken: vi.fn<() => string | null>(() => 'token'),
      refreshAccessToken: vi.fn<() => Promise<boolean>>(async () => true),
    },
  };
});

vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return {
    ...actual,
    WSClient: mocks.FakeWSClient,
    getApiClient: () => mocks.client,
  };
});

const { WebSocketProvider } = await import('./WebSocketProvider.tsx');
const { useWebSocket } = await import('./useWebSocket.ts');

const makeFactory = (): WebSocketFactory =>
  vi.fn((_url: string) => ({
    readyState: 0,
    send: () => {},
    close: () => {},
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
  }));

beforeEach(() => {
  mocks.instances.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  mocks.instances.length = 0;
});

describe('WebSocketProvider lifecycle', () => {
  test('connects when enabled=true', () => {
    const factory = makeFactory();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WebSocketProvider wsUrl="ws://test/ws" webSocketFactory={factory} enabled>
        {children}
      </WebSocketProvider>
    );
    const { result } = renderHook(() => useWebSocket(), { wrapper });
    expect(mocks.instances.length).toBe(1);
    expect(mocks.instances[0]!.connect).toHaveBeenCalledOnce();
    expect(result.current.isConnected).toBe(false);
  });

  test('does not connect when enabled=false', () => {
    const factory = makeFactory();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WebSocketProvider wsUrl="ws://test/ws" webSocketFactory={factory} enabled={false}>
        {children}
      </WebSocketProvider>
    );
    renderHook(() => useWebSocket(), { wrapper });
    expect(mocks.instances.length).toBe(0);
  });

  test('onStateChange flips isConnected', async () => {
    const factory = makeFactory();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WebSocketProvider wsUrl="ws://test/ws" webSocketFactory={factory}>
        {children}
      </WebSocketProvider>
    );
    const { result } = renderHook(() => useWebSocket(), { wrapper });

    act(() => {
      mocks.instances[0]!._simulate(true);
    });
    expect(result.current.isConnected).toBe(true);

    act(() => {
      mocks.instances[0]!._simulate(false);
    });
    expect(result.current.isConnected).toBe(false);
  });
});

describe('WebSocketProvider passthrough', () => {
  test('subscribe delegates to WSClient', () => {
    const factory = makeFactory();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WebSocketProvider wsUrl="ws://test/ws" webSocketFactory={factory}>
        {children}
      </WebSocketProvider>
    );
    const { result } = renderHook(() => useWebSocket(), { wrapper });

    const handler: MessageHandler = () => {};
    result.current.subscribe('chat:message', handler);
    expect(mocks.instances[0]!.subscribe).toHaveBeenCalledWith('chat:message', handler);
  });

  test('send delegates to WSClient', () => {
    const factory = makeFactory();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <WebSocketProvider wsUrl="ws://test/ws" webSocketFactory={factory}>
        {children}
      </WebSocketProvider>
    );
    const { result } = renderHook(() => useWebSocket(), { wrapper });

    result.current.send({ type: 'ping' });
    expect(mocks.instances[0]!.send).toHaveBeenCalledWith({ type: 'ping' });
  });
});

describe('WebSocketProvider cleanup', () => {
  test('unmount with closeDelayMs=0 closes immediately', () => {
    const factory = makeFactory();
    const { unmount } = render(
      <WebSocketProvider wsUrl="ws://test/ws" webSocketFactory={factory}>
        <span />
      </WebSocketProvider>,
    );
    expect(mocks.instances.length).toBe(1);
    unmount();
    expect(mocks.instances[0]!.close).toHaveBeenCalled();
  });

  test('unmount with closeDelayMs>0 defers close', async () => {
    vi.useFakeTimers();
    try {
      const factory = makeFactory();
      const { unmount } = render(
        <WebSocketProvider wsUrl="ws://test/ws" webSocketFactory={factory} closeDelayMs={50}>
          <span />
        </WebSocketProvider>,
      );
      unmount();
      expect(mocks.instances[0]!.close).not.toHaveBeenCalled();
      vi.advanceTimersByTime(60);
      expect(mocks.instances[0]!.close).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('useWebSocket guard', () => {
  test('throws outside WebSocketProvider', async () => {
    await waitFor(() => {
      expect(() => renderHook(() => useWebSocket())).toThrow(/must be used within WebSocketProvider/);
    });
  });
});
