import { useEffect, useState } from 'react';
import { notificationsApi, validateNotificationCount } from '@forge/sdk';
import { useWebSocket } from '@forge/sdk-react';

export function useUnreadCount(): number {
  const { subscribe } = useWebSocket();
  const [count, setCount] = useState(0);

  useEffect(() => {
    let cancelled = false;

    notificationsApi
      .getCount()
      .then((res) => {
        if (!cancelled) setCount(res.unread_count);
      })
      .catch(() => {
        // REST fallback failure is non-fatal — WS will populate eventually
      });

    const unsub = subscribe('notification:count', (data) => {
      const parsed = validateNotificationCount(data);
      if (!parsed) return;
      setCount(parsed.unread_count);
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [subscribe]);

  return count;
}
