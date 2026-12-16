import { useEffect } from 'react';
import { registerForPush } from '@forge/sdk';
import { useAuth } from '@forge/sdk-react';
import { pushAdapter } from '../adapters/pushAdapter.ts';
import { setupPushHandlers } from '../hooks/usePushNotifications.ts';

export function PushRegistrationGate(): null {
  const { isAuthenticated } = useAuth();

  useEffect(() => {
    setupPushHandlers();
  }, []);

  useEffect(() => {
    if (!isAuthenticated) return;
    registerForPush(pushAdapter).catch(() => {
      // registerForPush already swallows internally; this is belt-and-suspenders
    });
  }, [isAuthenticated]);

  return null;
}
