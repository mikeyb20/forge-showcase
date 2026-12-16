import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { PushAdapter, PushPlatform } from '@forge/sdk';

export class RNPushAdapter implements PushAdapter {
  readonly provider = 'expo' as const;
  readonly platform: PushPlatform = Platform.OS === 'ios' ? 'ios' : 'android';

  async getDeviceToken(): Promise<string | null> {
    const current = await Notifications.getPermissionsAsync();
    let status = current.status;
    if (status !== 'granted') {
      const requested = await Notifications.requestPermissionsAsync();
      status = requested.status;
    }
    if (status !== 'granted') return null;

    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Default',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }

    try {
      const result = await Notifications.getExpoPushTokenAsync();
      return result.data ?? null;
    } catch {
      return null;
    }
  }

  async setBadgeCount(n: number): Promise<void> {
    await Notifications.setBadgeCountAsync(Math.max(0, n));
  }
}
