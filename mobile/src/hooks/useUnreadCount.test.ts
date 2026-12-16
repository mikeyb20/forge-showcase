// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const { mockNotificationsApi, mockSubscribe } = vi.hoisted(() => ({
  mockNotificationsApi: { getCount: vi.fn() },
  mockSubscribe: vi.fn(),
}));

vi.mock('@forge/sdk', () => ({
  notificationsApi: mockNotificationsApi,
  validateNotificationCount: (data: Record<string, unknown>) =>
    typeof data.unread_count === 'number' ? { unread_count: data.unread_count } : null,
}));
vi.mock('@forge/sdk-react', () => ({
  useWebSocket: () => ({ subscribe: mockSubscribe }),
}));

import { useUnreadCount } from './useUnreadCount.ts';

beforeEach(() => {
  mockNotificationsApi.getCount.mockReset();
  mockSubscribe.mockReset();
});

describe('useUnreadCount', () => {
  test('seeds via REST then updates from WS event', async () => {
    mockNotificationsApi.getCount.mockResolvedValue({ unread_count: 4 });
    let wsHandler: ((d: Record<string, unknown>) => void) | null = null;
    mockSubscribe.mockImplementation(
      (type: string, h: (d: Record<string, unknown>) => void) => {
        if (type === 'notification:count') wsHandler = h;
        return () => {};
      },
    );

    const { result } = renderHook(() => useUnreadCount());
    await waitFor(() => expect(result.current).toBe(4));

    act(() => wsHandler!({ unread_count: 7 }));
    expect(result.current).toBe(7);
  });

  test('ignores invalid WS payloads', async () => {
    mockNotificationsApi.getCount.mockResolvedValue({ unread_count: 2 });
    let wsHandler: ((d: Record<string, unknown>) => void) | null = null;
    mockSubscribe.mockImplementation(
      (type: string, h: (d: Record<string, unknown>) => void) => {
        if (type === 'notification:count') wsHandler = h;
        return () => {};
      },
    );

    const { result } = renderHook(() => useUnreadCount());
    await waitFor(() => expect(result.current).toBe(2));

    act(() => wsHandler!({ wrong_field: 99 }));
    expect(result.current).toBe(2);
  });

  test('REST failure leaves count at 0', async () => {
    mockNotificationsApi.getCount.mockRejectedValue(new Error('500'));
    mockSubscribe.mockReturnValue(() => {});

    const { result } = renderHook(() => useUnreadCount());
    expect(result.current).toBe(0);
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current).toBe(0);
  });

  test('unsubscribes WS handler on unmount', async () => {
    mockNotificationsApi.getCount.mockResolvedValue({ unread_count: 0 });
    const unsub = vi.fn();
    mockSubscribe.mockReturnValue(unsub);
    const { unmount } = renderHook(() => useUnreadCount());
    unmount();
    expect(unsub).toHaveBeenCalledTimes(1);
  });
});
