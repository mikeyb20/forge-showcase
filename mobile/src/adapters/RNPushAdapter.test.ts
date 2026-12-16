import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockNotifications, mockPlatform } = vi.hoisted(() => ({
  mockNotifications: {
    getPermissionsAsync: vi.fn(),
    requestPermissionsAsync: vi.fn(),
    setNotificationChannelAsync: vi.fn(),
    getExpoPushTokenAsync: vi.fn(),
    setBadgeCountAsync: vi.fn(),
    AndroidImportance: { DEFAULT: 3 },
  },
  mockPlatform: { OS: 'android' as 'android' | 'ios' },
}));

vi.mock('expo-notifications', () => mockNotifications);
vi.mock('react-native', () => ({ Platform: mockPlatform }));

import { RNPushAdapter } from './RNPushAdapter.ts';

beforeEach(() => {
  mockNotifications.getPermissionsAsync.mockReset();
  mockNotifications.requestPermissionsAsync.mockReset();
  mockNotifications.setNotificationChannelAsync.mockReset().mockResolvedValue(undefined);
  mockNotifications.getExpoPushTokenAsync.mockReset();
  mockNotifications.setBadgeCountAsync.mockReset().mockResolvedValue(undefined);
  mockPlatform.OS = 'android';
});

describe('RNPushAdapter constructor', () => {
  test('provider is "expo"', () => {
    expect(new RNPushAdapter().provider).toBe('expo');
  });

  test('platform reads Platform.OS at construction', () => {
    mockPlatform.OS = 'ios';
    expect(new RNPushAdapter().platform).toBe('ios');
    mockPlatform.OS = 'android';
    expect(new RNPushAdapter().platform).toBe('android');
  });
});

describe('RNPushAdapter.getDeviceToken', () => {
  test('returns null when permission denied (initial + request)', async () => {
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'denied' });
    mockNotifications.requestPermissionsAsync.mockResolvedValue({ status: 'denied' });
    expect(await new RNPushAdapter().getDeviceToken()).toBeNull();
    expect(mockNotifications.requestPermissionsAsync).toHaveBeenCalled();
    expect(mockNotifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
  });

  test('returns token when permission already granted (no request prompt)', async () => {
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'granted' });
    mockNotifications.getExpoPushTokenAsync.mockResolvedValue({ data: 'ExpoToken[abc]' });
    expect(await new RNPushAdapter().getDeviceToken()).toBe('ExpoToken[abc]');
    expect(mockNotifications.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  test('returns token when permission requested+granted', async () => {
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'denied' });
    mockNotifications.requestPermissionsAsync.mockResolvedValue({ status: 'granted' });
    mockNotifications.getExpoPushTokenAsync.mockResolvedValue({ data: 'ExpoToken[xyz]' });
    expect(await new RNPushAdapter().getDeviceToken()).toBe('ExpoToken[xyz]');
  });

  test('configures Android channel on Android', async () => {
    mockPlatform.OS = 'android';
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'granted' });
    mockNotifications.getExpoPushTokenAsync.mockResolvedValue({ data: 't' });
    await new RNPushAdapter().getDeviceToken();
    expect(mockNotifications.setNotificationChannelAsync).toHaveBeenCalledWith('default', {
      name: 'Default',
      importance: 3,
    });
  });

  test('skips Android channel on iOS', async () => {
    mockPlatform.OS = 'ios';
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'granted' });
    mockNotifications.getExpoPushTokenAsync.mockResolvedValue({ data: 't' });
    await new RNPushAdapter().getDeviceToken();
    expect(mockNotifications.setNotificationChannelAsync).not.toHaveBeenCalled();
  });

  test('returns null when getExpoPushTokenAsync rejects', async () => {
    mockNotifications.getPermissionsAsync.mockResolvedValue({ status: 'granted' });
    mockNotifications.getExpoPushTokenAsync.mockRejectedValue(new Error('network'));
    expect(await new RNPushAdapter().getDeviceToken()).toBeNull();
  });
});

describe('RNPushAdapter.setBadgeCount', () => {
  test('clamps negative input to 0', async () => {
    await new RNPushAdapter().setBadgeCount(-3);
    expect(mockNotifications.setBadgeCountAsync).toHaveBeenCalledWith(0);
  });

  test('passes through non-negative count', async () => {
    await new RNPushAdapter().setBadgeCount(5);
    expect(mockNotifications.setBadgeCountAsync).toHaveBeenCalledWith(5);
  });

  test('treats 0 as 0', async () => {
    await new RNPushAdapter().setBadgeCount(0);
    expect(mockNotifications.setBadgeCountAsync).toHaveBeenCalledWith(0);
  });
});
