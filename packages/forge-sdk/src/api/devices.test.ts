import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: {
    post: vi.fn(),
    del: vi.fn(),
  },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { devicesApi } from './devices.ts';

beforeEach(() => {
  mockClient.post.mockReset();
  mockClient.del.mockReset();
});

describe('devicesApi.register', () => {
  test('posts to /api/v1/devices with token, provider, platform', async () => {
    mockClient.post.mockResolvedValue({ id: 7, created_at: '2026-04-30T00:00:00Z' });
    const res = await devicesApi.register({
      token: 'ExponentPushToken[abc]',
      provider: 'expo',
      platform: 'android',
    });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/devices', {
      token: 'ExponentPushToken[abc]',
      provider: 'expo',
      platform: 'android',
    });
    expect(res).toEqual({ id: 7, created_at: '2026-04-30T00:00:00Z' });
  });
});

describe('devicesApi.unregister', () => {
  test('deletes /api/v1/devices with { token } body', async () => {
    mockClient.del.mockResolvedValue(undefined);
    await devicesApi.unregister('ExponentPushToken[abc]');
    expect(mockClient.del).toHaveBeenCalledWith('/api/v1/devices', {
      token: 'ExponentPushToken[abc]',
    });
  });
});
