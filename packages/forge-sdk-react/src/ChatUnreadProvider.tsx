import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { chatApi, validateChatMessage, validateChatUnread } from '@forge/sdk';
import { useWebSocket } from './useWebSocket.ts';
import { useAuth } from './useAuth.ts';

/**
 * Unread chat messages per channel for the signed-in user, shared by the chat
 * tab badge, the Home summary and the channel list. REST baseline on sign-in
 * (and on refresh()), then the WS chat:unread snapshot and chat:message events.
 */
export interface ChatUnreadContextValue {
  unreadCounts: Map<number, number>;
  totalUnread: number;
  /** Refetch the counts over REST (pull-to-refresh, or after reconnecting). */
  refresh: () => Promise<void>;
  markRead: (channelId: number) => void;
  resetCounts: (counts: Map<number, number>) => void;
  setActiveChatChannel: (channelId: number | null) => void;
}

// eslint-disable-next-line react-refresh/only-export-components
export const ChatUnreadContext = createContext<ChatUnreadContextValue | null>(null);

export function ChatUnreadProvider({ children }: { children: ReactNode }) {
  const ws = useWebSocket();
  const { isAuthenticated } = useAuth();
  const [unreadCounts, setUnreadCounts] = useState<Map<number, number>>(new Map());
  const activeChatChannelRef = useRef<number | null>(null);
  const hasFetchedRef = useRef(false);

  const setActiveChatChannel = useCallback((channelId: number | null) => {
    activeChatChannelRef.current = channelId;
    if (channelId !== null) {
      setUnreadCounts((prev) => {
        if (!prev.has(channelId) || prev.get(channelId) === 0) return prev;
        const next = new Map(prev);
        next.delete(channelId);
        return next;
      });
    }
  }, []);

  const markRead = useCallback((channelId: number) => {
    setUnreadCounts((prev) => {
      if (!prev.has(channelId) || prev.get(channelId) === 0) return prev;
      const next = new Map(prev);
      next.delete(channelId);
      return next;
    });
  }, []);

  const resetCounts = useCallback((counts: Map<number, number>) => {
    const activeId = activeChatChannelRef.current;
    if (activeId !== null) {
      counts.delete(activeId);
    }
    setUnreadCounts(counts);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const channels = await chatApi.listChannels();
      const counts = new Map<number, number>();
      const activeId = activeChatChannelRef.current;
      for (const ch of channels) {
        if (ch.unreadCount > 0 && ch.id !== activeId) {
          counts.set(ch.id, ch.unreadCount);
        }
      }
      setUnreadCounts(counts);
    } catch {
      // Keep the last counts; the WS snapshot or the next refresh fills them in.
    }
  }, []);

  // REST fallback: fetch initial unread counts on sign-in.
  // The WS chat:unread snapshot may arrive before the handler is registered, so
  // this guarantees a baseline regardless of WS timing.
  useEffect(() => {
    if (!isAuthenticated || hasFetchedRef.current) return;
    hasFetchedRef.current = true;
    void refresh();
  }, [isAuthenticated, refresh]);

  // Subscribe to WS events
  useEffect(() => {
    if (!ws.isConnected) return;

    const unsubs: Array<() => void> = [];

    // chat:unread — server snapshot on connect
    unsubs.push(
      ws.subscribe('chat:unread', (data) => {
        const parsed = validateChatUnread(data);
        if (!parsed) return;
        const counts = new Map<number, number>();
        const activeId = activeChatChannelRef.current;
        for (const [chId, count] of parsed.counts) {
          if (count > 0 && chId !== activeId) {
            counts.set(chId, count);
          }
        }
        setUnreadCounts(counts);
      }),
    );

    // chat:message — increment unless user is viewing that channel
    unsubs.push(
      ws.subscribe('chat:message', (data) => {
        const parsed = validateChatMessage(data);
        if (!parsed) return;
        const { channelId } = parsed;
        if (channelId === activeChatChannelRef.current) return;
        setUnreadCounts((prev) => {
          const next = new Map(prev);
          next.set(channelId, (prev.get(channelId) ?? 0) + 1);
          return next;
        });
      }),
    );

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [ws, ws.isConnected]);

  const totalUnread = useMemo(() => {
    let total = 0;
    for (const count of unreadCounts.values()) {
      total += count;
    }
    return total;
  }, [unreadCounts]);

  const value: ChatUnreadContextValue = useMemo(
    () => ({
      unreadCounts,
      totalUnread,
      refresh,
      markRead,
      resetCounts,
      setActiveChatChannel,
    }),
    [unreadCounts, totalUnread, refresh, markRead, resetCounts, setActiveChatChannel],
  );

  return <ChatUnreadContext value={value}>{children}</ChatUnreadContext>;
}
