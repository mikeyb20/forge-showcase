import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type { Notification } from '@forge/sdk';
import { notificationsApi } from '@forge/sdk';
import { useWebSocket } from '../hooks/useWebSocket.ts';
import { logger } from '../utils/logger.ts';
import {
  validateNotificationCount,
  validateNotificationNew,
} from '@forge/sdk';

interface ToastItem {
  id: number;
  notification: Notification;
  expiresAt: number;
}

export interface NotificationContextValue {
  unreadCount: number;
  notifications: Notification[];
  isLoading: boolean;
  hasMore: boolean;
  loadNotifications: () => Promise<void>;
  loadMore: () => Promise<void>;
  markRead: (id: number) => Promise<void>;
  markAllRead: () => Promise<void>;
  toasts: ToastItem[];
  dismissToast: (id: number) => void;
}

// eslint-disable-next-line react-refresh/only-export-components
export const NotificationContext = createContext<NotificationContextValue | null>(null);

export function NotificationProvider({ children }: { children: ReactNode }) {
  const ws = useWebSocket();
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const cursorRef = useRef<string | undefined>(undefined);
  const loadedRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

  // Fetch initial unread count via REST
  useEffect(() => {
    notificationsApi.getCount()
      .then((data) => setUnreadCount(data.unread_count))
      .catch((e) => logger.warn('notifications', 'Failed to fetch count', e));
  }, []);

  // Subscribe to WS notification events
  useEffect(() => {
    if (!ws.isConnected) return;

    const unsubs: Array<() => void> = [];

    unsubs.push(
      ws.subscribe('notification:new', (data) => {
        const parsed = validateNotificationNew(data);
        if (!parsed) return;
        const notif = parsed.notification;
        setNotifications((prev) => {
          // If this notification ID already exists, update it (coalesced notification)
          const existingIdx = prev.findIndex((n) => n.id === notif.id);
          if (existingIdx !== -1) {
            const updated = [...prev];
            updated.splice(existingIdx, 1);
            return [notif, ...updated];
          }
          return [notif, ...prev];
        });

        // Add/update toast
        setToasts((prev) => {
          const filtered = prev.filter((t) => t.id !== notif.id);
          const next = [{ id: notif.id, notification: notif, expiresAt: Date.now() + 5000 }, ...filtered];
          return next.slice(0, 3);
        });
      }),
    );

    unsubs.push(
      ws.subscribe('notification:count', (data) => {
        const parsed = validateNotificationCount(data);
        if (!parsed) return;
        setUnreadCount(parsed.unread_count);
      }),
    );

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [ws, ws.isConnected]);

  // Toast auto-dismiss timer
  useEffect(() => {
    toastTimerRef.current = setInterval(() => {
      setToasts((prev) => {
        const now = Date.now();
        const next = prev.filter((t) => t.expiresAt > now);
        return next.length !== prev.length ? next : prev;
      });
    }, 1000);

    return () => {
      if (toastTimerRef.current) clearInterval(toastTimerRef.current);
    };
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Lazy-load notification list (called when bell dropdown opens)
  const loadNotifications = useCallback(async () => {
    if (loadedRef.current || isLoading) return;
    setIsLoading(true);
    try {
      const data = await notificationsApi.list(20);
      setNotifications(data.notifications);
      setHasMore(data.has_more);
      cursorRef.current = data.next_cursor;
      loadedRef.current = true;
    } catch (e) {
      logger.warn('notifications', 'Failed to fetch notifications', e);
    } finally {
      setIsLoading(false);
    }
  }, [isLoading]);

  const loadMore = useCallback(async () => {
    if (!hasMore || isLoading) return;
    setIsLoading(true);
    try {
      const data = await notificationsApi.list(20, cursorRef.current);
      setNotifications((prev) => [...prev, ...data.notifications]);
      setHasMore(data.has_more);
      cursorRef.current = data.next_cursor;
    } catch (e) {
      logger.warn('notifications', 'Failed to load more notifications', e);
    } finally {
      setIsLoading(false);
    }
  }, [hasMore, isLoading]);

  const markRead = useCallback(async (id: number) => {
    try {
      await notificationsApi.markRead(id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)),
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (e) {
      logger.warn('notifications', 'Failed to mark read', e);
    }
  }, []);

  const markAllRead = useCallback(async () => {
    try {
      await notificationsApi.markAllRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
      setUnreadCount(0);
    } catch (e) {
      logger.warn('notifications', 'Failed to mark all read', e);
    }
  }, []);

  const value: NotificationContextValue = useMemo(
    () => ({
      unreadCount,
      notifications,
      isLoading,
      hasMore,
      loadNotifications,
      loadMore,
      markRead,
      markAllRead,
      toasts,
      dismissToast,
    }),
    [unreadCount, notifications, isLoading, hasMore, loadNotifications, loadMore,
     markRead, markAllRead, toasts, dismissToast],
  );

  return <NotificationContext value={value}>{children}</NotificationContext>;
}
