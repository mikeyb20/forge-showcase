import { getApiClient } from '../configure.ts';
import type { PushProvider, PushPlatform } from '../adapters/PushAdapter.ts';

export interface RegisterDeviceRequest {
  token: string;
  provider: PushProvider;
  platform: PushPlatform;
}

export interface RegisterDeviceResponse {
  id: number;
  created_at: string;
}

export const devicesApi = {
  register(req: RegisterDeviceRequest): Promise<RegisterDeviceResponse> {
    return getApiClient().post<RegisterDeviceResponse>('/api/v1/devices', req);
  },

  unregister(token: string): Promise<void> {
    return getApiClient().del<void>('/api/v1/devices', { token });
  },
};
