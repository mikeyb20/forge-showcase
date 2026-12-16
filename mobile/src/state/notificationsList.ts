import type { Notification } from '@forge/sdk';

export interface NotificationsPage {
  items: Notification[];
  cursor: string | undefined;
  hasMore: boolean;
}

export function emptyPage(): NotificationsPage {
  return { items: [], cursor: undefined, hasMore: false };
}

export function appendPage(prev: NotificationsPage, page: NotificationsPage): NotificationsPage {
  return {
    items: [...prev.items, ...page.items],
    cursor: page.cursor,
    hasMore: page.hasMore,
  };
}

export function markAllItemsRead(items: Notification[]): Notification[] {
  return items.map((n) => ({ ...n, is_read: true }));
}

export function markOneItemRead(items: Notification[], id: number): Notification[] {
  return items.map((x) => (x.id === id ? { ...x, is_read: true } : x));
}
