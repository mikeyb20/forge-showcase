// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('expo-notifications', () => ({
  setNotificationHandler: vi.fn(),
  addNotificationReceivedListener: vi.fn().mockReturnValue({ remove: vi.fn() }),
  addNotificationResponseReceivedListener: vi.fn().mockReturnValue({ remove: vi.fn() }),
  getLastNotificationResponseAsync: vi.fn().mockResolvedValue(null),
}));

// usePushNotifications transitively imports navigationRef → @react-navigation/native,
// which fails to load in jsdom (uses RN-only modules). Mock the boundary.
vi.mock('../navigation/navigationRef.ts', () => ({ navigateToTarget: vi.fn() }));

import { useForegroundNotification } from './usePushNotifications.ts';
import { foregroundStore, type PushedNotification } from '../state/foregroundStore.ts';

const make = (title: string): PushedNotification => ({
  title,
  body: 'b',
  targetUrl: '/chat/1',
});

beforeEach(() => foregroundStore.set(null));
afterEach(() => foregroundStore.set(null));

describe('useForegroundNotification', () => {
  test('initial value is null when store is empty', () => {
    const { result } = renderHook(() => useForegroundNotification());
    expect(result.current.current).toBeNull();
  });

  test('initial value reads from foregroundStore', () => {
    foregroundStore.set(make('preset'));
    const { result } = renderHook(() => useForegroundNotification());
    expect(result.current.current?.title).toBe('preset');
  });

  test('reflects subsequent foregroundStore.set calls', () => {
    const { result } = renderHook(() => useForegroundNotification());
    act(() => foregroundStore.set(make('hello')));
    expect(result.current.current?.title).toBe('hello');
    act(() => foregroundStore.set(null));
    expect(result.current.current).toBeNull();
  });

  test('dismiss() clears the store', () => {
    foregroundStore.set(make('x'));
    const { result } = renderHook(() => useForegroundNotification());
    act(() => result.current.dismiss());
    expect(foregroundStore.get()).toBeNull();
  });

  test('unmount does not throw on subsequent store updates', () => {
    const { unmount } = renderHook(() => useForegroundNotification());
    unmount();
    expect(() => foregroundStore.set(make('post-unmount'))).not.toThrow();
  });
});
