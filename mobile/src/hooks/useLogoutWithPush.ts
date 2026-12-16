import { useCallback } from 'react';
import { devicesApi, type PushAdapter } from '@forge/sdk';
import { useAuth } from '@forge/sdk-react';

export function useLogoutWithPush(adapter: PushAdapter): () => Promise<void> {
  const { logout } = useAuth();
  return useCallback(async () => {
    try {
      const token = await adapter.getDeviceToken();
      if (token) await devicesApi.unregister(token);
    } catch {
      // swallow — never block logout on push cleanup failure
    }
    await logout();
  }, [adapter, logout]);
}
