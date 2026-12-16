export type PushProvider = 'expo' | 'fcm' | 'apns';
export type PushPlatform = 'ios' | 'android';

export interface DeviceInfo {
  token: string;
  provider: PushProvider;
  platform: PushPlatform;
}

export interface PushAdapter {
  readonly provider: PushProvider;
  readonly platform: PushPlatform;
  getDeviceToken(): Promise<string | null>;
  setBadgeCount?(n: number): Promise<void>;
}
