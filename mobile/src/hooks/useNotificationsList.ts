import { useCallback, useState } from 'react';
import { notificationsApi } from '@forge/sdk';
import {
  appendPage,
  emptyPage,
  markAllItemsRead,
  markOneItemRead,
  type NotificationsPage,
} from '../state/notificationsList.ts';

export const NOTIFICATIONS_PAGE_SIZE = 20;

// Shared notifications-list state: initial load, pagination, mark read/all-read.
// Used by both the Notifications screen and the Home start screen.
export function useNotificationsList() {
  const [page, setPage] = useState<NotificationsPage>(emptyPage());
  const [isLoading, setLoading] = useState(true);
  const [isMutating, setMutating] = useState(false);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    try {
      const res = await notificationsApi.list(NOTIFICATIONS_PAGE_SIZE);
      setPage({ items: res.notifications, cursor: res.next_cursor, hasMore: res.has_more });
    } catch {
      /* empty state shows */
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMore = useCallback(async () => {
    if (!page.hasMore || isLoading) return;
    try {
      const res = await notificationsApi.list(NOTIFICATIONS_PAGE_SIZE, page.cursor);
      setPage((prev) =>
        appendPage(prev, {
          items: res.notifications,
          cursor: res.next_cursor,
          hasMore: res.has_more,
        }),
      );
    } catch {
      /* ignore */
    }
  }, [page.hasMore, page.cursor, isLoading]);

  const markAllRead = useCallback(async () => {
    if (isMutating) return;
    setMutating(true);
    try {
      await notificationsApi.markAllRead();
      setPage((prev) => ({ ...prev, items: markAllItemsRead(prev.items) }));
    } catch {
      /* ignore */
    } finally {
      setMutating(false);
    }
  }, [isMutating]);

  const markOneRead = useCallback((id: number) => {
    notificationsApi.markRead(id).catch(() => {});
    setPage((prev) => ({ ...prev, items: markOneItemRead(prev.items, id) }));
  }, []);

  return { page, isLoading, loadInitial, loadMore, markAllRead, markOneRead };
}
