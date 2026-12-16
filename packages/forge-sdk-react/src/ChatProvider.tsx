import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type { ApiClient, Channel, Message, MessageAttachment, RawWsMessage, TypingUser } from '@forge/sdk';
import {
  chatApi,
  MessageCache,
  TypingTracker,
  uuidv4,
  validateChannelArchive,
  validateChatAck,
  validateChatMessage,
  validateChatTyping,
} from '@forge/sdk';
import { useAuth } from './useAuth.ts';
import { useWebSocket } from './useWebSocket.ts';

export interface ChatContextValue {
  channels: Channel[];
  channelsLoading: boolean;
  activeChannelId: number | null;
  setActiveChannelId: (id: number | null) => void;
  messages: Message[];
  messagesLoading: boolean;
  hasMoreMessages: boolean;
  loadMoreMessages: () => Promise<void>;
  sendMessage: (content: string, attachment?: MessageAttachment) => void;
  editMessage: (messageId: number, content: string) => Promise<void>;
  deleteMessage: (messageId: number) => Promise<void>;
  typingUsers: TypingUser[];
  sendTyping: () => void;
  markChannelRead: () => void;
  refreshChannels: () => Promise<void>;
  refreshActiveChannel: () => Promise<void>;
  createChannel: (name: string, isPublic?: boolean) => Promise<void>;
  deleteChannel: (channelId: number) => Promise<void>;
}

export interface ChatProviderProps {
  children: ReactNode;
  client?: ApiClient;
  /** Called with a Map<channelId, unreadCount> on channel list refetch. */
  onUnreadCountsReset?: (counts: Map<number, number>) => void;
  /** Called when the user reads the active channel. */
  onChannelMarkedRead?: (channelId: number) => void;
  /** Called when the active channel changes (null when none). */
  onActiveChannelChange?: (channelId: number | null) => void;
}

// eslint-disable-next-line react-refresh/only-export-components
export const ChatContext = createContext<ChatContextValue | null>(null);

function mapWsMessage(channelId: number, raw: RawWsMessage): Message {
  return {
    id: raw.id,
    channelId,
    senderId: raw.sender_id,
    senderName: raw.sender_name,
    senderDisplayName: raw.sender_display_name ?? null,
    senderAvatarPath: raw.sender_avatar ?? null,
    content: raw.content,
    createdAt: raw.created_at,
    editedAt: raw.edited_at ?? null,
    attachment: raw.attachment
      ? {
          fileId: raw.attachment.file_id,
          filename: raw.attachment.filename,
          mimeType: raw.attachment.mime_type,
          sizeBytes: raw.attachment.size_bytes,
        }
      : null,
  };
}

export function ChatProvider({
  children,
  onUnreadCountsReset,
  onChannelMarkedRead,
  onActiveChannelChange,
}: ChatProviderProps) {
  const { user, isAuthenticated } = useAuth();
  const ws = useWebSocket();

  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelsLoading, setChannelsLoading] = useState(true);
  const [activeChannelId, setActiveChannelId] = useState<number | null>(null);
  const [messagesLoading, setMessagesLoading] = useState(false);

  const messageCacheRef = useRef<MessageCache>(new MessageCache());
  const [messagesVersion, setMessagesVersion] = useState(0);

  const typingTrackerRef = useRef<TypingTracker>(new TypingTracker());
  const [typingVersion, setTypingVersion] = useState(0);

  const typingThrottleRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typingCleanupRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const activeChannelIdRef = useRef<number | null>(null);
  activeChannelIdRef.current = activeChannelId;

  const bumpMessages = useCallback(() => {
    setMessagesVersion((v) => v + 1);
  }, []);

  const bumpTyping = useCallback(() => {
    setTypingVersion((v) => v + 1);
  }, []);

  // ── Fetch channels ───────────────────────────────────────────────
  const refreshChannels = useCallback(async () => {
    try {
      const list = await chatApi.listChannels();
      const activeId = activeChannelIdRef.current;
      setChannels(
        list.map((ch) => (ch.id === activeId ? { ...ch, unreadCount: 0 } : ch)),
      );
      const counts = new Map<number, number>();
      for (const ch of list) {
        if (ch.unreadCount > 0 && ch.id !== activeId) {
          counts.set(ch.id, ch.unreadCount);
        }
      }
      onUnreadCountsReset?.(counts);
    } catch {
      // swallow; log in caller via custom logger if needed
    } finally {
      setChannelsLoading(false);
    }
  }, [onUnreadCountsReset]);

  useEffect(() => {
    if (!isAuthenticated) return;
    refreshChannels();
  }, [isAuthenticated, refreshChannels]);

  // ── Fetch messages when active channel changes ───────────────────
  useEffect(() => {
    if (activeChannelId === null) return;
    const channelToFetch = activeChannelId;
    const cache = messageCacheRef.current;

    const entry = cache.getEntry(channelToFetch);
    if (entry.loaded) {
      setMessagesLoading(false);
      return;
    }

    let cancelled = false;

    async function fetchInitialMessages() {
      setMessagesLoading(true);
      try {
        const data = await chatApi.listMessages(channelToFetch);
        if (cancelled) return;
        cache.replace(channelToFetch, data.messages, data.hasMore, data.nextCursor);
        bumpMessages();
      } catch {
        if (!cancelled) {
          cache.markLoaded(channelToFetch);
          cache.markNoMore(channelToFetch);
          bumpMessages();
        }
      } finally {
        if (!cancelled) setMessagesLoading(false);
      }
    }

    fetchInitialMessages();
    return () => {
      cancelled = true;
    };
  }, [activeChannelId, bumpMessages]);

  // ── Load more (older) messages ───────────────────────────────────
  const loadMoreMessages = useCallback(async () => {
    if (activeChannelId === null) return;
    const cache = messageCacheRef.current;
    const entry = cache.getEntry(activeChannelId);
    if (!entry.loaded || !entry.hasMore || messagesLoading) return;

    setMessagesLoading(true);
    try {
      const data = await chatApi.listMessages(activeChannelId, entry.nextCursor);
      cache.prepend(activeChannelId, data.messages, data.hasMore, data.nextCursor);
      bumpMessages();
    } catch {
      cache.markNoMore(activeChannelId);
      bumpMessages();
    } finally {
      setMessagesLoading(false);
    }
  }, [activeChannelId, messagesLoading, bumpMessages]);

  // ── Refetch active channel (web uses this for visibility refetch) ─
  const refreshActiveChannel = useCallback(async () => {
    const channelId = activeChannelIdRef.current;
    if (channelId === null) return;
    try {
      const data = await chatApi.listMessages(channelId);
      messageCacheRef.current.refetch(channelId, data.messages, data.hasMore, data.nextCursor);
      bumpMessages();
    } catch {
      // swallow
    }
  }, [bumpMessages]);

  // ── Send message ─────────────────────────────────────────────────
  const sendMessage = useCallback(
    (content: string, attachment?: MessageAttachment) => {
      if (activeChannelId === null) return;
      if (!content.trim() && !attachment) return;  // allow attachment-only (empty caption)

      const tempId = uuidv4();
      const optimistic: Message = {
        id: -1,
        channelId: activeChannelId,
        senderId: user!.id,
        senderName: user!.username,
        senderDisplayName: user!.displayName ?? null,
        senderAvatarPath: user!.avatarPath ?? null,
        content: content.trim(),
        createdAt: new Date().toISOString(),
        editedAt: null,
        attachment: attachment ?? null,
        isPending: true,
        tempId,
      };

      const cache = messageCacheRef.current;
      cache.append(activeChannelId, optimistic);
      bumpMessages();

      if (ws.isConnected) {
        ws.send({
          type: 'chat:send',
          channelId: activeChannelId,
          content: content.trim(),
          ...(attachment ? { attachment_file_id: attachment.fileId } : {}),
        });
      } else {
        chatApi
          .sendMessage(activeChannelId, content.trim(), attachment?.fileId)
          .then((msg) => {
            cache.resolveOptimistic(activeChannelId, tempId, { ...msg, isPending: false });
            bumpMessages();
          })
          .catch(() => {
            cache.removeByTempId(activeChannelId, tempId);
            bumpMessages();
          });
      }
    },
    [activeChannelId, user, ws, bumpMessages],
  );

  const editMessage = useCallback(
    async (messageId: number, content: string) => {
      if (activeChannelId === null) return;
      await chatApi.editMessage(activeChannelId, messageId, content);
      messageCacheRef.current.update(activeChannelId, messageId, {
        content,
        editedAt: new Date().toISOString(),
      });
      bumpMessages();
    },
    [activeChannelId, bumpMessages],
  );

  const deleteMessage = useCallback(
    async (messageId: number) => {
      if (activeChannelId === null) return;
      await chatApi.deleteMessage(activeChannelId, messageId);
      messageCacheRef.current.remove(activeChannelId, messageId);
      bumpMessages();
    },
    [activeChannelId, bumpMessages],
  );

  const sendTyping = useCallback(() => {
    if (activeChannelId === null || !ws.isConnected) return;
    if (typingThrottleRef.current) return;

    ws.send({ type: 'chat:typing', channelId: activeChannelId });
    typingThrottleRef.current = setTimeout(() => {
      typingThrottleRef.current = undefined;
    }, 3000);
  }, [activeChannelId, ws]);

  const createChannel = useCallback(async (name: string, isPublic?: boolean) => {
    const channel = await chatApi.createChannel(name, isPublic);
    setChannels((prev) => [channel, ...prev]);
    setActiveChannelId(channel.id);
  }, []);

  const deleteChannel = useCallback(async (channelId: number) => {
    await chatApi.deleteChannel(channelId);
    setChannels((prev) => prev.filter((ch) => ch.id !== channelId));
    messageCacheRef.current.deleteChannel(channelId);
    if (activeChannelIdRef.current === channelId) {
      setActiveChannelId(null);
    }
  }, []);

  const markChannelRead = useCallback(() => {
    if (activeChannelId === null) return;
    const items = messageCacheRef.current.getItems(activeChannelId);
    const lastMsg = items[items.length - 1];
    if (!lastMsg || lastMsg.id < 0) return;

    if (ws.isConnected) {
      ws.send({ type: 'chat:read', channelId: activeChannelId, messageId: lastMsg.id });
    }
    chatApi.markRead(activeChannelId, lastMsg.id).catch(() => {});

    setChannels((prev) => {
      const idx = prev.findIndex((c) => c.id === activeChannelId);
      if (idx === -1 || prev[idx]!.unreadCount === 0) return prev;
      return prev.map((ch) =>
        ch.id === activeChannelId ? { ...ch, unreadCount: 0 } : ch,
      );
    });

    onChannelMarkedRead?.(activeChannelId);
  }, [activeChannelId, ws, onChannelMarkedRead]);

  // ── WebSocket subscriptions ──────────────────────────────────────
  useEffect(() => {
    if (!ws.isConnected) return;

    const unsubs: Array<() => void> = [];
    const cache = messageCacheRef.current;
    const typing = typingTrackerRef.current;

    unsubs.push(
      ws.subscribe('chat:message', (data) => {
        const parsed = validateChatMessage(data);
        if (!parsed) return;
        const { channelId, message: rawMsg } = parsed;
        const mapped = mapWsMessage(channelId, rawMsg);

        if (cache.hasById(channelId, mapped.id)) return;
        cache.append(channelId, mapped);
        bumpMessages();

        setChannels((prev) =>
          prev.map((ch) => {
            if (ch.id !== channelId) return ch;
            return {
              ...ch,
              lastMessageAt: mapped.createdAt,
              unreadCount:
                channelId === activeChannelIdRef.current
                  ? ch.unreadCount
                  : ch.unreadCount + 1,
            };
          }),
        );

        if (typing.remove(mapped.senderId)) bumpTyping();
      }),
    );

    unsubs.push(
      ws.subscribe('chat:ack', (data) => {
        const parsed = validateChatAck(data);
        if (!parsed) return;
        const { channelId, messageId } = parsed;
        if (!user) return;
        if (cache.resolveOptimisticBySender(channelId, user.id, messageId)) {
          bumpMessages();
        }
      }),
    );

    unsubs.push(
      ws.subscribe('chat:typing', (data) => {
        const parsed = validateChatTyping(data);
        if (!parsed) return;
        const { channelId, userId, username } = parsed;
        if (channelId !== activeChannelIdRef.current) return;
        if (userId === user?.id) return;
        typing.add(userId, username);
        bumpTyping();
      }),
    );

    unsubs.push(
      ws.subscribe('chat:edit', (data) => {
        const parsed = validateChatMessage(data);
        if (!parsed) return;
        const { channelId, message: rawMsg } = parsed;
        const mapped = mapWsMessage(channelId, rawMsg);
        if (
          cache.update(channelId, mapped.id, {
            content: mapped.content,
            editedAt: mapped.editedAt,
          })
        ) {
          bumpMessages();
        }
      }),
    );

    unsubs.push(
      ws.subscribe('chat:delete', (data) => {
        const parsed = validateChatAck(data);
        if (!parsed) return;
        const { channelId, messageId } = parsed;
        if (cache.remove(channelId, messageId)) bumpMessages();
      }),
    );

    unsubs.push(
      ws.subscribe('chat:channel:archive', (data) => {
        const parsed = validateChannelArchive(data);
        if (!parsed) return;
        const { channelId } = parsed;
        setChannels((prev) => prev.filter((ch) => ch.id !== channelId));
        cache.deleteChannel(channelId);
        if (activeChannelIdRef.current === channelId) {
          setActiveChannelId(null);
        }
      }),
    );

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [ws, ws.isConnected, user, bumpMessages, bumpTyping]);

  // Typing cleanup interval (1s)
  useEffect(() => {
    typingCleanupRef.current = setInterval(() => {
      if (typingTrackerRef.current.cleanup()) bumpTyping();
    }, 1000);
    return () => {
      if (typingCleanupRef.current) clearInterval(typingCleanupRef.current);
    };
  }, [bumpTyping]);

  // Refetch messages on WS reconnect
  const prevConnectedRef = useRef(false);
  useEffect(() => {
    if (!ws.isConnected) {
      prevConnectedRef.current = false;
      return;
    }
    if (!prevConnectedRef.current && activeChannelIdRef.current !== null) {
      const channelId = activeChannelIdRef.current;
      chatApi
        .listMessages(channelId)
        .then((data) => {
          messageCacheRef.current.refetch(channelId, data.messages, data.hasMore, data.nextCursor);
          bumpMessages();
        })
        .catch(() => {});
    }
    prevConnectedRef.current = true;
  }, [ws.isConnected, bumpMessages]);

  // Active-channel-change side effects
  useEffect(() => {
    onActiveChannelChange?.(activeChannelId);
    if (ws.isConnected) {
      ws.send({ type: 'chat:focus', channelId: activeChannelId ?? 0 });
    }
    return () => {
      onActiveChannelChange?.(null);
      // Tell the server this channel is no longer on screen. The socket outlives
      // the chat page, and the server skips notifications for a channel a
      // connection still has in focus, so leaving Chat must clear it.
      if (activeChannelId !== null && ws.isConnected) {
        ws.send({ type: 'chat:focus', channelId: 0 });
      }
    };
  }, [activeChannelId, ws, onActiveChannelChange]);

  // Clear typing on active channel change
  useEffect(() => {
    typingTrackerRef.current.clear();
    bumpTyping();
  }, [activeChannelId, bumpTyping]);

  const currentMessages = useMemo(() => {
    void messagesVersion;
    if (activeChannelId === null) return [];
    return messageCacheRef.current.getItems(activeChannelId);
  }, [activeChannelId, messagesVersion]);

  const hasMoreMessages = useMemo(() => {
    void messagesVersion;
    if (activeChannelId === null) return false;
    return messageCacheRef.current.getEntry(activeChannelId).hasMore;
  }, [activeChannelId, messagesVersion]);

  const typingUsers = useMemo(() => {
    void typingVersion;
    return typingTrackerRef.current.getActive();
  }, [typingVersion]);

  const value: ChatContextValue = useMemo(
    () => ({
      channels,
      channelsLoading,
      activeChannelId,
      setActiveChannelId,
      messages: currentMessages,
      messagesLoading,
      hasMoreMessages,
      loadMoreMessages,
      sendMessage,
      editMessage,
      deleteMessage,
      typingUsers,
      sendTyping,
      markChannelRead,
      refreshChannels,
      refreshActiveChannel,
      createChannel,
      deleteChannel,
    }),
    [
      channels,
      channelsLoading,
      activeChannelId,
      currentMessages,
      messagesLoading,
      hasMoreMessages,
      loadMoreMessages,
      sendMessage,
      editMessage,
      deleteMessage,
      typingUsers,
      sendTyping,
      markChannelRead,
      refreshChannels,
      refreshActiveChannel,
      createChannel,
      deleteChannel,
    ],
  );

  return <ChatContext value={value}>{children}</ChatContext>;
}
