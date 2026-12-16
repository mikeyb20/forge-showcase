import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockDevicesApi } = vi.hoisted(() => ({
  mockDevicesApi: {
    register: vi.fn(),
    unregister: vi.fn(),
  },
}));

vi.mock('../api/devices.ts', () => ({
  devicesApi: mockDevicesApi,
}));

import { registerForPush } from './registerForPush.ts';
import type { PushAdapter } from '../adapters/PushAdapter.ts';

function makeAdapter(token: string | null): PushAdapter {
  return {
    provider: 'expo',
    platform: 'android',
    getDeviceToken: vi.fn().mockResolvedValue(token),
  };
}

beforeEach(() => {
  mockDevicesApi.register.mockReset();
  mockDevicesApi.unregister.mockReset();
});

describe('registerForPush', () => {
  test('returns null when adapter token is null and never calls devicesApi', async () => {
    const adapter = makeAdapter(null);
    const result = await registerForPush(adapter);
    expect(result).toBeNull();
    expect(mockDevicesApi.register).not.toHaveBeenCalled();
  });

  test('returns null when adapter token is empty string', async () => {
    const adapter = makeAdapter('');
    const result = await registerForPush(adapter);
    expect(result).toBeNull();
    expect(mockDevicesApi.register).not.toHaveBeenCalled();
  });

  test('posts with provider and platform from adapter, returns DeviceInfo', async () => {
    mockDevicesApi.register.mockResolvedValue({ id: 1, created_at: '2026-04-30T00:00:00Z' });
    const adapter = makeAdapter('ExponentPushToken[xyz]');
    const result = await registerForPush(adapter);
    expect(mockDevicesApi.register).toHaveBeenCalledWith({
      token: 'ExponentPushToken[xyz]',
      provider: 'expo',
      platform: 'android',
    });
    expect(result).toEqual({
      token: 'ExponentPushToken[xyz]',
      provider: 'expo',
      platform: 'android',
    });
  });

  test('swallows register error and returns null (does not throw)', async () => {
    mockDevicesApi.register.mockRejectedValue(new Error('500 server error'));
    const adapter = makeAdapter('ExponentPushToken[xyz]');
    const result = await registerForPush(adapter);
    expect(result).toBeNull();
  });
});
