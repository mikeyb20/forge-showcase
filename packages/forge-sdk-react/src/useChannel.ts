import { useMemo } from 'react';
import type { Message, TypingUser } from '@forge/sdk';
import { useChat } from './useChat.ts';

export interface UseChannelResult {
  messages: Message[];
  hasMore: boolean;
  isLoading: boolean;
  typingUsers: TypingUser[];
  send: (content: string) => void;
  sendTyping: () => void;
  markRead: () => void;
  editMessage: (messageId: number, content: string) => Promise<void>;
  deleteMessage: (messageId: number) => Promise<void>;
  loadOlder: () => Promise<void>;
}

const EMPTY_RESULT: UseChannelResult = {
  messages: [],
  hasMore: false,
  isLoading: false,
  typingUsers: [],
  send: () => {},
  sendTyping: () => {},
  markRead: () => {},
  editMessage: async () => {},
  deleteMessage: async () => {},
  loadOlder: async () => {},
};

/**
 * Scoped accessor for a single channel. Returns an empty, no-op shape when
 * `channelId` is not the provider's `activeChannelId`. Callers are expected
 * to set the active channel on screen navigation (web uses user gesture;
 * mobile uses screen lifecycle).
 */
export function useChannel(channelId: number): UseChannelResult {
  const chat = useChat();
  return useMemo<UseChannelResult>(() => {
    if (chat.activeChannelId !== channelId) return EMPTY_RESULT;
    return {
      messages: chat.messages,
      hasMore: chat.hasMoreMessages,
      isLoading: chat.messagesLoading,
      typingUsers: chat.typingUsers,
      send: chat.sendMessage,
      sendTyping: chat.sendTyping,
      markRead: chat.markChannelRead,
      editMessage: chat.editMessage,
      deleteMessage: chat.deleteMessage,
      loadOlder: chat.loadMoreMessages,
    };
  }, [
    channelId,
    chat.activeChannelId,
    chat.messages,
    chat.hasMoreMessages,
    chat.messagesLoading,
    chat.typingUsers,
    chat.sendMessage,
    chat.sendTyping,
    chat.markChannelRead,
    chat.editMessage,
    chat.deleteMessage,
    chat.loadMoreMessages,
  ]);
}
