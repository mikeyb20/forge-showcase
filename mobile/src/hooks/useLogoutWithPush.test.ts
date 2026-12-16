// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const { mockLogout, mockUnregister } = vi.hoisted(() => ({
  mockLogout: vi.fn(),
  mockUnregister: vi.fn(),
}));

vi.mock('@forge/sdk', () => ({ devicesApi: { unregister: mockUnregister } }));
vi.mock('@forge/sdk-react', () => ({ useAuth: () => ({ logout: mockLogout }) }));

import { useLogoutWithPush } from './useLogoutWithPush.ts';
import type { PushAdapter } from '@forge/sdk';

const makeAdapter = (token: string | null, rejectToken = false): PushAdapter => ({
  provider: 'expo',
  platform: 'android',
  getDeviceToken: vi
    .fn()
    .mockImplementation(() =>
      rejectToken ? Promise.reject(new Error('perm')) : Promise.resolve(token),
    ),
});

beforeEach(() => {
  mockLogout.mockReset().mockResolvedValue(undefined);
  mockUnregister.mockReset();
});

describe('useLogoutWithPush', () => {
  test('unregisters then calls logout (in that order)', async () => {
    mockUnregister.mockResolvedValue(undefined);
    const { result } = renderHook(() => useLogoutWithPush(makeAdapter('ExpoToken[1]')));
    await act(async () => {
      await result.current();
    });
    expect(mockUnregister).toHaveBeenCalledWith('ExpoToken[1]');
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(mockUnregister.mock.invocationCallOrder[0]!).toBeLessThan(
      mockLogout.mock.invocationCallOrder[0]!,
    );
  });

  test('skips unregister when token is null but still logs out', async () => {
    const { result } = renderHook(() => useLogoutWithPush(makeAdapter(null)));
    await act(async () => {
      await result.current();
    });
    expect(mockUnregister).not.toHaveBeenCalled();
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  test('swallows unregister error and still logs out', async () => {
    mockUnregister.mockRejectedValue(new Error('network'));
    const { result } = renderHook(() => useLogoutWithPush(makeAdapter('ExpoToken[1]')));
    await act(async () => {
      await result.current();
    });
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  test('swallows getDeviceToken error and still logs out', async () => {
    const { result } = renderHook(() => useLogoutWithPush(makeAdapter(null, true)));
    await act(async () => {
      await result.current();
    });
    expect(mockUnregister).not.toHaveBeenCalled();
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });
});
