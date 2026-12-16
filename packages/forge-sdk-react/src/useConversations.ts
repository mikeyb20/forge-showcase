import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NotFoundError, assistantApi, errorMessage } from '@forge/sdk';
import type { AssistantConversation } from '@forge/sdk';

/** What an untitled chat is called until its first message names it. */
export const UNTITLED_CHAT = 'Untitled chat';

export function conversationTitle(c: AssistantConversation): string {
  return c.title || UNTITLED_CHAT;
}

/**
 * An empty untitled chat already in the list. "New chat" reuses it, so repeated taps don't
 * pile up blank chats (web and phone).
 */
export function blankConversation(items: readonly AssistantConversation[]): AssistantConversation | undefined {
  return items.find((c) => !c.title && !c.preview);
}

/** Conversations per page in the /assistant list. */
export const CONVERSATION_PAGE = 30;

export interface ConversationsState {
  items: AssistantConversation[];
  /** The first page for the current search has arrived. */
  ready: boolean;
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  /** Put a new or changed conversation at the top (a new message moves it up). */
  upsert: (c: AssistantConversation) => void;
  create: () => Promise<AssistantConversation>;
  rename: (id: number, title: string) => Promise<AssistantConversation>;
  remove: (id: number) => Promise<void>;
}

/**
 * The caller's saved assistant conversations, newest first, for one search (server-side
 * title search, cursor paged with "Load more").
 */
export function useConversations(query: string): ConversationsState {
  const [items, setItems] = useState<AssistantConversation[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  useEffect(() => {
    const gen = ++generation.current;
    setLoading(true);
    setReady(false);
    setError(null);
    assistantApi
      .conversations({ q: query, limit: CONVERSATION_PAGE })
      .then((page) => {
        if (gen !== generation.current) return;
        setItems(page.items);
        setCursor(page.hasMore ? page.nextCursor : null);
        setReady(true);
      })
      .catch((e: unknown) => {
        if (gen !== generation.current) return;
        // The conversation routes exist only while the assistant is on (assistant_enabled).
        setError(
          e instanceof NotFoundError
            ? 'The assistant is turned off on this server.'
            : errorMessage(e, 'Could not load your chats.'),
        );
      })
      .finally(() => {
        if (gen === generation.current) setLoading(false);
      });
  }, [query]);

  const loadMore = useCallback(async () => {
    if (!cursor) return;
    const gen = generation.current;
    setLoading(true);
    try {
      const page = await assistantApi.conversations({ q: query, cursor, limit: CONVERSATION_PAGE });
      if (gen !== generation.current) return;
      setItems((prev) => [...prev, ...page.items.filter((c) => !prev.some((p) => p.id === c.id))]);
      setCursor(page.hasMore ? page.nextCursor : null);
    } catch (e) {
      if (gen === generation.current) setError(errorMessage(e, 'Could not load more chats.'));
    } finally {
      if (gen === generation.current) setLoading(false);
    }
  }, [cursor, query]);

  const upsert = useCallback((c: AssistantConversation) => {
    setItems((prev) => [c, ...prev.filter((p) => p.id !== c.id)]);
  }, []);

  const create = useCallback(async () => {
    const c = await assistantApi.createConversation();
    upsert(c);
    return c;
  }, [upsert]);

  const rename = useCallback(async (id: number, title: string) => {
    const c = await assistantApi.updateConversation(id, { title });
    // Renaming doesn't move it: same place in the list.
    setItems((prev) => prev.map((p) => (p.id === id ? c : p)));
    return c;
  }, []);

  const remove = useCallback(async (id: number) => {
    await assistantApi.deleteConversation(id);
    setItems((prev) => prev.filter((p) => p.id !== id));
  }, []);

  const hasMore = cursor !== null;
  return useMemo(
    () => ({ items, ready, loading, error, hasMore, loadMore, upsert, create, rename, remove }),
    [items, ready, loading, error, hasMore, loadMore, upsert, create, rename, remove],
  );
}
