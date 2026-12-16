import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: {
    getBaseUrl: vi.fn(),
    put: vi.fn(),
    setAccessToken: vi.fn(),
    setRefreshToken: vi.fn(),
  },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { usersApi } from './users.ts';

beforeEach(() => {
  mockClient.getBaseUrl.mockReset();
  mockClient.put.mockReset();
  mockClient.setAccessToken.mockReset();
  mockClient.setRefreshToken.mockReset();
  mockClient.getBaseUrl.mockReturnValue('');
});

describe('usersApi.avatarUrl', () => {
  test('returns null when the user has no avatar', () => {
    expect(usersApi.avatarUrl({ avatarPath: null })).toBeNull();
  });

  test('prepends the configured baseUrl (mobile)', () => {
    mockClient.getBaseUrl.mockReturnValue('http://10.0.2.2:8080');
    expect(usersApi.avatarUrl({ avatarPath: '/storage/avatars/x.png' })).toBe(
      'http://10.0.2.2:8080/storage/avatars/x.png',
    );
  });

  test('returns the path unchanged on web (empty baseUrl)', () => {
    expect(usersApi.avatarUrl({ avatarPath: '/storage/avatars/x.png' })).toBe(
      '/storage/avatars/x.png',
    );
  });
});

describe('usersApi.changePassword', () => {
  test('keeps this device signed in with the fresh session from the reply (app)', async () => {
    mockClient.put.mockResolvedValue({ message: 'Password updated', access_token: 'a2', media_token: 'm2', refresh_token: 'r2' });
    await usersApi.changePassword({ currentPassword: 'old-password-1', newPassword: 'new-password-12' });
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/users/me/password', {
      current_password: 'old-password-1',
      new_password: 'new-password-12',
    });
    expect(mockClient.setAccessToken).toHaveBeenCalledWith('a2', undefined, 'm2');
    expect(mockClient.setRefreshToken).toHaveBeenCalledWith('r2');
  });

  test('browsers get the refresh token as a cookie, so only the access token is set', async () => {
    mockClient.put.mockResolvedValue({ message: 'Password updated', access_token: 'a2' });
    await usersApi.changePassword({ currentPassword: 'old-password-1', newPassword: 'new-password-12' });
    expect(mockClient.setAccessToken).toHaveBeenCalledWith('a2', undefined, null);
    expect(mockClient.setRefreshToken).not.toHaveBeenCalled();
  });
});
