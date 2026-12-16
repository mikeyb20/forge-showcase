import { devicesApi } from '../api/devices.ts';
import type { DeviceInfo, PushAdapter } from '../adapters/PushAdapter.ts';
import { logger } from '../util/logger.ts';

export async function registerForPush(adapter: PushAdapter): Promise<DeviceInfo | null> {
  const token = await adapter.getDeviceToken();
  if (!token) {
    logger.info('notifications', 'push: no token returned (permission denied or simulator)');
    return null;
  }
  const info: DeviceInfo = { token, provider: adapter.provider, platform: adapter.platform };
  try {
    await devicesApi.register(info);
  } catch (err) {
    logger.warn('notifications', 'push: device register failed', err);
    return null;
  }
  return info;
}
