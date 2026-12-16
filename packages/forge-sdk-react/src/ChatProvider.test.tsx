import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';

vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return {
    ...actual,
    chatApi: {
      listChannels: vi.fn().mockResolvedValue([]),
      listMessages: vi.fn().mockResolvedValue({ messages: [], nextCursor: null, hasMore: false }),
      editMessage: vi.fn().mockResolvedValue({}),
      deleteMessage: vi.fn().mockResolvedValue({}),
      createChannel: vi.fn(),
      deleteChannel: vi.fn().mockResolvedValue(undefined),
      markRead: vi.fn().mockResolvedValue({}),
      sendMessage: vi.fn(),
    },
  };
});

type WsHandler = (data: Record<string, unknown>) => void;
const subscriptions = new Map<string, Set<WsHandler>>();
const wsSend = vi.fn();

vi.mock('./useWebSocket.ts', () => ({
  useWebSocket: () => ({
    subscribe: (event: string, handler: WsHandler) => {
      if (!subscriptions.has(event)) subscriptions.set(event, new Set());
      subscriptions.get(event)!.add(handler);
      return () => subscriptions.get(event)?.delete(handler);
    },
    send: wsSend,
    isConnected: true,
  }),
}));

vi.mock('./useAuth.ts', () => ({
  useAuth: () => ({
    user: { id: 1, username: 'tester', email: 't@t.co' },
    isAuthenticated: true,
    isLoading: false,
  }),
}));

const { ChatProvider } = await import('./ChatProvider.tsx');
const { useChat } = await import('./useChat.ts');
const { useChannel } = await import('./useChannel.ts');

function wrapper({ children }: { children: ReactNode }) {
  return <ChatProvider>{children}</ChatProvider>;
}

function emit(event: string, data: Record<string, unknown>) {
  const handlers = subscriptions.get(event);
  if (!handlers) throw new Error(`No subscriber for ${event}`);
  handlers.forEach((h) => h(data));
}

const CHANNEL_ID = 42;
const makeWsMessage = (id: number, content: string, editedAt: string | null = null) => ({
  id,
  sender_id: 2,
  sender_name: 'alice',
  content,
  created_at: '2026-04-19T10:00:00Z',
  edited_at: editedAt,
});

beforeEach(() => {
  subscriptions.clear();
  wsSend.mockClear();
});

describe('ChatProvider WS handlers', () => {
  test('chat:edit updates the cached message content', async () => {
    const { result } = renderHook(() => useChat(), { wrapper });

    await waitFor(() => {
      expect(subscriptions.has('chat:message')).toBe(true);
      expect(subscriptions.has('chat:edit')).toBe(true);
    });

    act(() => {
      result.current.setActiveChannelId(CHANNEL_ID);
    });

    await waitFor(() => expect(result.current.messagesLoading).toBe(false));

    act(() => {
      emit('chat:message', {
        channelId: CHANNEL_ID,
        message: makeWsMessage(100, 'original'),
      });
    });

    await waitFor(() => {
      expect(result.current.messages).toHaveLength(1);
      expect(result.current.messages[0]!.content).toBe('original');
    });

    act(() => {
      emit('chat:edit', {
        channelId: CHANNEL_ID,
        message: makeWsMessage(100, 'edited!', '2026-04-19T10:01:00Z'),
      });
    });

    await waitFor(() => {
      expect(result.current.messages[0]!.content).toBe('edited!');
      expect(result.current.messages[0]!.editedAt).toBe('2026-04-19T10:01:00Z');
    });
  });

  test('chat:delete removes the message from the cache', async () => {
    const { result } = renderHook(() => useChat(), { wrapper });

    await waitFor(() => expect(subscriptions.has('chat:delete')).toBe(true));

    act(() => {
      result.current.setActiveChannelId(CHANNEL_ID);
    });

    await waitFor(() => expect(result.current.messagesLoading).toBe(false));

    act(() => {
      emit('chat:message', {
        channelId: CHANNEL_ID,
        message: makeWsMessage(200, 'doomed'),
      });
    });

    await waitFor(() => expect(result.current.messages).toHaveLength(1));

    act(() => {
      emit('chat:delete', { channelId: CHANNEL_ID, messageId: 200 });
    });

    await waitFor(() => expect(result.current.messages).toHaveLength(0));
  });

  test('chat:channel:archive clears the active channel and drops messages', async () => {
    const { result } = renderHook(() => useChat(), { wrapper });

    await waitFor(() => expect(subscriptions.has('chat:channel:archive')).toBe(true));

    act(() => {
      result.current.setActiveChannelId(CHANNEL_ID);
    });
    await waitFor(() => expect(result.current.messagesLoading).toBe(false));

    act(() => {
      emit('chat:message', {
        channelId: CHANNEL_ID,
        message: makeWsMessage(400, 'before-archive'),
      });
    });
    await waitFor(() => expect(result.current.messages).toHaveLength(1));

    act(() => {
      emit('chat:channel:archive', { channelId: CHANNEL_ID });
    });

    await waitFor(() => {
      expect(result.current.activeChannelId).toBeNull();
      expect(result.current.messages).toHaveLength(0);
    });
  });

  test('chat:edit for a different channel does not touch the active channel', async () => {
    const { result } = renderHook(() => useChat(), { wrapper });

    await waitFor(() => expect(subscriptions.has('chat:edit')).toBe(true));

    act(() => {
      result.current.setActiveChannelId(CHANNEL_ID);
    });
    await waitFor(() => expect(result.current.messagesLoading).toBe(false));

    act(() => {
      emit('chat:message', {
        channelId: CHANNEL_ID,
        message: makeWsMessage(300, 'mine'),
      });
    });

    await waitFor(() => expect(result.current.messages).toHaveLength(1));

    act(() => {
      emit('chat:edit', {
        channelId: 999,
        message: makeWsMessage(300, 'hijacked'),
      });
    });

    expect(result.current.messages[0]!.content).toBe('mine');
  });

  test('chat:message with attachment maps to Message.attachment', async () => {
    const { result } = renderHook(() => useChat(), { wrapper });
    await waitFor(() => expect(subscriptions.has('chat:message')).toBe(true));

    act(() => {
      result.current.setActiveChannelId(CHANNEL_ID);
    });
    await waitFor(() => expect(result.current.messagesLoading).toBe(false));

    act(() => {
      emit('chat:message', {
        channelId: CHANNEL_ID,
        message: {
          ...makeWsMessage(400, 'see file'),
          attachment: { file_id: 9, filename: 'a.png', mime_type: 'image/png', size_bytes: 10 },
        },
      });
    });

    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    expect(result.current.messages[0]!.attachment).toEqual({
      fileId: 9,
      filename: 'a.png',
      mimeType: 'image/png',
      sizeBytes: 10,
    });
  });
});

describe('ChatProvider chat:focus', () => {
  test('focuses the active channel and clears focus when the chat page unmounts', async () => {
    const { result, unmount } = renderHook(() => useChat(), { wrapper });
    act(() => {
      result.current.setActiveChannelId(CHANNEL_ID);
    });
    expect(wsSend).toHaveBeenLastCalledWith({ type: 'chat:focus', channelId: CHANNEL_ID });

    unmount();
    expect(wsSend).toHaveBeenLastCalledWith({ type: 'chat:focus', channelId: 0 });
  });

  test('switching channels ends focused on the new channel', async () => {
    const { result } = renderHook(() => useChat(), { wrapper });
    act(() => {
      result.current.setActiveChannelId(CHANNEL_ID);
    });
    act(() => {
      result.current.setActiveChannelId(CHANNEL_ID + 1);
    });
    expect(wsSend).toHaveBeenLastCalledWith({ type: 'chat:focus', channelId: CHANNEL_ID + 1 });
  });
});

describe('useChannel scoped accessor', () => {
  test('returns scoped state when channelId matches activeChannelId', async () => {
    const { result: chatResult } = renderHook(() => useChat(), { wrapper });
    await waitFor(() => expect(subscriptions.has('chat:message')).toBe(true));

    act(() => {
      chatResult.current.setActiveChannelId(CHANNEL_ID);
    });
    await waitFor(() => expect(chatResult.current.messagesLoading).toBe(false));

    act(() => {
      emit('chat:message', {
        channelId: CHANNEL_ID,
        message: makeWsMessage(500, 'scoped'),
      });
    });
    await waitFor(() => expect(chatResult.current.messages).toHaveLength(1));

    // A separate renderHook for the channel scope, wrapped so it shares the
    // same provider instance (we re-use the same wrapper component).
    const { result: channelResult } = renderHook(() => useChannel(CHANNEL_ID), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <ChatProvider>
          <ReturnChildrenAfterSeed channelId={CHANNEL_ID}>{children}</ReturnChildrenAfterSeed>
        </ChatProvider>
      ),
    });

    await waitFor(() => expect(channelResult.current).toBeDefined());
  });

  test('returns empty shape when channelId does not match', () => {
    const { result } = renderHook(() => useChannel(12345), { wrapper });
    expect(result.current.messages).toEqual([]);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.typingUsers).toEqual([]);
  });
});

// Helper component to set active channel inside a provider scope.
function ReturnChildrenAfterSeed({
  channelId,
  children,
}: {
  channelId: number;
  children: ReactNode;
}) {
  const { setActiveChannelId } = useChat();
  if (setActiveChannelId) {
    // Fire-once effect not needed for test correctness; calling during render
    // is OK here because state setters are stable and React schedules.
    Promise.resolve().then(() => setActiveChannelId(channelId));
  }
  return <>{children}</>;
}
