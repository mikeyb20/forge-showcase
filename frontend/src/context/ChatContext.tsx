import { useCallback, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { ChatProvider as SdkChatProvider, useChat } from '@forge/sdk-react';
import { useChatUnread } from '../hooks/useChatUnread.ts';
import { logger } from '../utils/logger.ts';

function VisibilityRefetcher() {
  const { refreshActiveChannel } = useChat();
  const lastFetchRef = useRef(0);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastFetchRef.current < 5000) return;
      lastFetchRef.current = now;
      refreshActiveChannel().catch((e) => {
        logger.warn('chat', 'Visibility refetch failed', e);
      });
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [refreshActiveChannel]);

  return null;
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const {
    resetCounts: resetUnreadCounts,
    markRead: markChannelUnread,
    setActiveChatChannel: setActiveUnreadChannel,
  } = useChatUnread();

  const onUnreadCountsReset = useCallback(
    (counts: Map<number, number>) => {
      resetUnreadCounts(counts);
    },
    [resetUnreadCounts],
  );

  const onChannelMarkedRead = useCallback(
    (channelId: number) => {
      markChannelUnread(channelId);
    },
    [markChannelUnread],
  );

  const onActiveChannelChange = useCallback(
    (channelId: number | null) => {
      setActiveUnreadChannel(channelId);
    },
    [setActiveUnreadChannel],
  );

  return (
    <SdkChatProvider
      onUnreadCountsReset={onUnreadCountsReset}
      onChannelMarkedRead={onChannelMarkedRead}
      onActiveChannelChange={onActiveChannelChange}
    >
      <VisibilityRefetcher />
      {children}
    </SdkChatProvider>
  );
}
