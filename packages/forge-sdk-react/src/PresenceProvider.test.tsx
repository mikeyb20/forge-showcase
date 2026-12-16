import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';

type WsHandler = (data: Record<string, unknown>) => void;
const subscriptions = new Map<string, Set<WsHandler>>();
let mockIsConnected = true;

vi.mock('./useWebSocket.ts', () => ({
  useWebSocket: () => ({
    subscribe: (event: string, handler: WsHandler) => {
      if (!subscriptions.has(event)) subscriptions.set(event, new Set());
      subscriptions.get(event)!.add(handler);
      return () => subscriptions.get(event)?.delete(handler);
    },
    send: vi.fn(),
    isConnected: mockIsConnected,
  }),
}));

const { PresenceProvider } = await import('./PresenceProvider.tsx');
const { usePresence } = await import('./usePresence.ts');

function wrapper({ children }: { children: ReactNode }) {
  return <PresenceProvider>{children}</PresenceProvider>;
}

function emit(event: string, data: Record<string, unknown>) {
  const handlers = subscriptions.get(event);
  if (!handlers) throw new Error(`no subs for ${event}`);
  handlers.forEach((h) => h(data));
}

beforeEach(() => {
  subscriptions.clear();
  mockIsConnected = true;
});

describe('PresenceProvider', () => {
  test('presence:list populates onlineUsers', () => {
    const { result } = renderHook(() => usePresence(), { wrapper });
    act(() => {
      emit('presence:list', {
        users: [
          { userId: 1, username: 'alice' },
          { userId: 2, username: 'bob' },
        ],
      });
    });
    expect(result.current.onlineUsers.size).toBe(2);
    expect(result.current.onlineUsers.get(1)).toBe('alice');
    expect(result.current.isOnline(1)).toBe(true);
    expect(result.current.isOnline(3)).toBe(false);
  });

  test('presence:update online adds entry', () => {
    const { result } = renderHook(() => usePresence(), { wrapper });
    act(() => {
      emit('presence:update', { userId: 5, username: 'carol', status: 'online' });
    });
    expect(result.current.isOnline(5)).toBe(true);
    expect(result.current.onlineUsers.get(5)).toBe('carol');
  });

  test('presence:update offline removes entry', () => {
    const { result } = renderHook(() => usePresence(), { wrapper });
    act(() => {
      emit('presence:list', { users: [{ userId: 9, username: 'dave' }] });
    });
    expect(result.current.isOnline(9)).toBe(true);
    act(() => {
      emit('presence:update', { userId: 9, username: 'dave', status: 'offline' });
    });
    expect(result.current.isOnline(9)).toBe(false);
  });

  test('malformed payloads are ignored', () => {
    const { result } = renderHook(() => usePresence(), { wrapper });
    act(() => {
      emit('presence:list', { garbage: true });
      emit('presence:update', { foo: 'bar' });
    });
    expect(result.current.onlineUsers.size).toBe(0);
  });
});

describe('usePresence guard', () => {
  test('throws outside PresenceProvider', () => {
    expect(() => renderHook(() => usePresence())).toThrow(/must be used within a PresenceProvider/);
  });
});
