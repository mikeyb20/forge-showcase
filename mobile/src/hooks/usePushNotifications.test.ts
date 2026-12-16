import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockNotifications, mockReceivedSub, mockResponseSub } = vi.hoisted(() => {
  const mockReceivedSub = { remove: vi.fn() };
  const mockResponseSub = { remove: vi.fn() };
  return {
    mockNotifications: {
      setNotificationHandler: vi.fn(),
      addNotificationReceivedListener: vi.fn().mockReturnValue(mockReceivedSub),
      addNotificationResponseReceivedListener: vi.fn().mockReturnValue(mockResponseSub),
      getLastNotificationResponseAsync: vi.fn().mockResolvedValue(null),
    },
    mockReceivedSub,
    mockResponseSub,
  };
});

vi.mock('expo-notifications', () => mockNotifications);
vi.mock('@forge/sdk', () => ({ notificationsApi: { markRead: vi.fn() } }));
vi.mock('../navigation/navigationRef.ts', () => ({ navigateToTarget: vi.fn() }));

import { setupPushHandlers, teardownPushHandlers } from './usePushNotifications.ts';

beforeEach(() => {
  teardownPushHandlers();
  mockNotifications.setNotificationHandler.mockReset();
  mockNotifications.addNotificationReceivedListener
    .mockReset()
    .mockReturnValue(mockReceivedSub);
  mockNotifications.addNotificationResponseReceivedListener
    .mockReset()
    .mockReturnValue(mockResponseSub);
  mockNotifications.getLastNotificationResponseAsync.mockReset().mockResolvedValue(null);
  mockReceivedSub.remove.mockReset();
  mockResponseSub.remove.mockReset();
});

afterEach(() => {
  teardownPushHandlers();
});

describe('setupPushHandlers', () => {
  test('installs notification handler + listeners on first call', () => {
    setupPushHandlers();
    expect(mockNotifications.setNotificationHandler).toHaveBeenCalledTimes(1);
    expect(mockNotifications.addNotificationReceivedListener).toHaveBeenCalledTimes(1);
    expect(mockNotifications.addNotificationResponseReceivedListener).toHaveBeenCalledTimes(1);
  });

  test('is idempotent — subsequent calls do not re-install', () => {
    setupPushHandlers();
    setupPushHandlers();
    setupPushHandlers();
    expect(mockNotifications.setNotificationHandler).toHaveBeenCalledTimes(1);
    expect(mockNotifications.addNotificationReceivedListener).toHaveBeenCalledTimes(1);
  });

  test('checks for cold-launch notification response', () => {
    setupPushHandlers();
    expect(mockNotifications.getLastNotificationResponseAsync).toHaveBeenCalledTimes(1);
  });
});

describe('teardownPushHandlers', () => {
  test('removes both subscriptions', () => {
    setupPushHandlers();
    teardownPushHandlers();
    expect(mockReceivedSub.remove).toHaveBeenCalledTimes(1);
    expect(mockResponseSub.remove).toHaveBeenCalledTimes(1);
  });

  test('after teardown, setupPushHandlers can re-install', () => {
    setupPushHandlers();
    teardownPushHandlers();
    setupPushHandlers();
    expect(mockNotifications.addNotificationReceivedListener).toHaveBeenCalledTimes(2);
    expect(mockNotifications.addNotificationResponseReceivedListener).toHaveBeenCalledTimes(2);
  });

  test('teardown without prior setup does not throw', () => {
    expect(() => teardownPushHandlers()).not.toThrow();
  });
});
