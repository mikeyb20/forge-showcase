import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: {
    post: vi.fn(),
    getRefreshToken: vi.fn(),
    clearRefreshToken: vi.fn(),
  },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { authApi } from './auth.ts';

beforeEach(() => {
  mockClient.post.mockReset();
  mockClient.getRefreshToken.mockReset();
  mockClient.clearRefreshToken.mockReset();
});

describe('authApi.logout (P6)', () => {
  test('phone: sends the saved refresh token so the server revokes it, then forgets it', async () => {
    mockClient.getRefreshToken.mockReturnValue('rt-123');
    mockClient.post.mockResolvedValue({ message: 'Logged out' });
    await authApi.logout();
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/auth/logout', { refresh_token: 'rt-123' });
    expect(mockClient.clearRefreshToken).toHaveBeenCalledTimes(1);
  });

  test('web: no saved token, no body (the cookie carries it)', async () => {
    mockClient.getRefreshToken.mockReturnValue(null);
    mockClient.post.mockResolvedValue({ message: 'Logged out' });
    await authApi.logout();
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/auth/logout', undefined);
  });

  test('forgets the saved token even when the server call fails', async () => {
    mockClient.getRefreshToken.mockReturnValue('rt-123');
    mockClient.post.mockRejectedValue(new Error('offline'));
    await expect(authApi.logout()).resolves.toBeUndefined();
    expect(mockClient.clearRefreshToken).toHaveBeenCalledTimes(1);
  });
});
