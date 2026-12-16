import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ASSISTANT_HISTORY_LIMIT,
  NotFoundError,
  ServiceUnavailableError,
  assistantApi,
  fillPendingWidget,
  errorMessage,
} from '@forge/sdk';
import type {
  AssistantConversation,
  AssistantReply,
  AssistantStoredMessage,
  AssistantTurn,
} from '@forge/sdk';

export interface AssistantEntry {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  /** Assistant entries: the skill outcome. Absent for user entries and errors. */
  reply?: AssistantReply;
  /** Assistant entries that failed to reach the server or model. */
  error?: boolean;
  /** Confirm-tier entries after the user answered (or the token ran out). */
  resolved?: 'confirmed' | 'cancelled';
  /** Loaded from a saved conversation, not produced in this session (no client actions). */
  stored?: boolean;
}

export interface UseAssistantOptions {
  /**
   * A saved conversation: its stored messages load (latest page first), every turn is sent
   * with its id (the server keeps the history and stores both sides), confirms store their
   * outcome there too. Undefined: an unsaved chat kept in memory (the header panel).
   */
  conversationId?: number;
  /** The conversation after a turn was stored (e.g. its new auto title). */
  onConversation?: (conversation: AssistantConversation) => void;
}

/** Messages per page when a saved conversation loads. */
export const ASSISTANT_MESSAGE_PAGE = 50;

export interface UseAssistantResult {
  entries: AssistantEntry[];
  busy: boolean;
  /** Send a request; resolves with the reply (or null on error) so callers can act on it. */
  send: (text: string) => Promise<AssistantReply | null>;
  /**
   * Run the entry's parked action. `token` picks one of the entry's choices instead (M-26:
   * several to-dos matched and the user tapped the one they meant).
   */
  confirm: (entryId: number, token?: string) => Promise<AssistantReply | null>;
  cancel: (entryId: number) => void;
  clear: () => void;
  /** Saved conversations: the stored messages are loading. */
  loading: boolean;
  /** Saved conversations: the stored messages could not load. */
  loadError: string | null;
  /** Saved conversations: earlier messages exist beyond the loaded ones. */
  hasEarlier: boolean;
  /** Saved conversations: load the page before the first loaded message. */
  loadEarlier: () => Promise<void>;
}

function storedEntry(m: AssistantStoredMessage, id: number): AssistantEntry {
  const entry: AssistantEntry = { id, role: m.role, text: m.content, stored: true };
  if (m.reply) entry.reply = m.reply;
  if (m.failed) entry.error = true;
  return entry;
}

export function friendlyAssistantError(e: unknown): string {
  if (e instanceof NotFoundError) return "The assistant isn't turned on for this server.";
  if (e instanceof ServiceUnavailableError) return "The assistant's model isn't running right now.";
  return errorMessage(e, 'The assistant could not answer. Try again.');
}

/**
 * Conversation state for the local assistant (shared by web and mobile). Keeps the last few
 * turns as history so follow-ups like "delete it" resolve, and runs confirm-tier actions only
 * when the user confirms that exact entry.
 */
export function useAssistant(options: UseAssistantOptions = {}): UseAssistantResult {
  const { conversationId } = options;
  const [entries, setEntries] = useState<AssistantEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(conversationId !== undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [earlierCursor, setEarlierCursor] = useState<string | null>(null);
  const nextId = useRef(1);
  const entriesRef = useRef<AssistantEntry[]>([]);
  entriesRef.current = entries;
  const onConversationRef = useRef(options.onConversation);
  onConversationRef.current = options.onConversation;
  // ask() waits for the model in the background; stop waiting when the screen goes away.
  // (A saved conversation's turns are stored by the server either way.)
  const waiting = useRef(new Set<AbortController>());
  useEffect(() => {
    const all = waiting.current;
    return () => {
      for (const c of all) c.abort();
    };
  }, []);

  // A saved conversation: load its latest messages. Switching shows the other one at once;
  // a reply still on its way for the old one is stored by the server, not shown here.
  const generation = useRef(0);
  useEffect(() => {
    const gen = ++generation.current;
    setEntries([]);
    setBusy(false);
    setEarlierCursor(null);
    setLoadError(null);
    if (conversationId === undefined) {
      setLoading(false);
      return;
    }
    setLoading(true);
    assistantApi
      .conversationMessages(conversationId, { limit: ASSISTANT_MESSAGE_PAGE })
      .then((page) => {
        if (gen !== generation.current) return;
        setEntries(page.items.map((m) => storedEntry(m, nextId.current++)));
        setEarlierCursor(page.hasMore ? page.nextCursor : null);
      })
      .catch((e: unknown) => {
        if (gen !== generation.current) return;
        setLoadError(errorMessage(e, 'Could not load this conversation.'));
      })
      .finally(() => {
        if (gen === generation.current) setLoading(false);
      });
  }, [conversationId]);

  const loadEarlier = useCallback(async () => {
    if (conversationId === undefined || !earlierCursor) return;
    const gen = generation.current;
    try {
      const page = await assistantApi.conversationMessages(conversationId, {
        cursor: earlierCursor,
        limit: ASSISTANT_MESSAGE_PAGE,
      });
      if (gen !== generation.current) return;
      const older = page.items.map((m) => storedEntry(m, nextId.current++));
      setEntries((prev) => [...older, ...prev]);
      setEarlierCursor(page.hasMore ? page.nextCursor : null);
    } catch (e) {
      if (gen === generation.current) setLoadError(errorMessage(e, 'Could not load earlier messages.'));
    }
  }, [conversationId, earlierCursor]);

  const push = useCallback((e: Omit<AssistantEntry, 'id'>) => {
    const entry = { ...e, id: nextId.current++ };
    setEntries((prev) => [...prev, entry]);
    return entry.id;
  }, []);

  const patch = useCallback((id: number, change: Partial<AssistantEntry>) => {
    setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, ...change } : e)));
  }, []);

  const send = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || busy) return null;
      const history: AssistantTurn[] = entriesRef.current
        .filter((e) => !e.error)
        .slice(-ASSISTANT_HISTORY_LIMIT)
        .map((e) => ({ role: e.role, content: e.text }));
      push({ role: 'user', text });
      setBusy(true);
      const ctrl = new AbortController();
      waiting.current.add(ctrl);
      const gen = generation.current;
      try {
        // A saved conversation's history is kept by the server.
        const reply =
          conversationId !== undefined
            ? await assistantApi.ask({ message: text, conversationId }, new Date(), {
                signal: ctrl.signal,
                onConversation: (c) => onConversationRef.current?.(c),
              })
            : await assistantApi.ask({ message: text, history }, new Date(), {
                signal: ctrl.signal,
              });
        // The user moved to another conversation meanwhile: the reply is stored, not shown.
        if (ctrl.signal.aborted || gen !== generation.current) return null;
        const id = push({ role: 'assistant', text: reply.message, reply });
        // Item 18: a widget reply the server had nothing cached for fills itself in.
        void fillPendingWidget(reply)
          .then((filled) => {
            if (filled && gen === generation.current) patch(id, { reply: filled });
          })
          .catch(() => {
            // The card keeps saying it is fetching; the message says to ask again.
          });
        return reply;
      } catch (e) {
        if (ctrl.signal.aborted || gen !== generation.current) return null;
        push({ role: 'assistant', text: friendlyAssistantError(e), error: true });
        return null;
      } finally {
        waiting.current.delete(ctrl);
        // A switch to another conversation already reset busy (and may be sending again).
        if (gen === generation.current) setBusy(false);
      }
    },
    [busy, conversationId, patch, push],
  );

  const confirm = useCallback(
    async (entryId: number, choiceToken?: string) => {
      const entry = entriesRef.current.find((e) => e.id === entryId);
      const token = choiceToken ?? entry?.reply?.confirmToken;
      if (!entry || !token || entry.resolved || busy) return null;
      patch(entryId, { resolved: 'confirmed' });
      setBusy(true);
      const gen = generation.current;
      try {
        const reply =
          conversationId !== undefined
            ? await assistantApi.confirm(token, conversationId)
            : await assistantApi.confirm(token);
        if (gen !== generation.current) return null;  // the user moved to another chat
        push({ role: 'assistant', text: reply.message, reply });
        return reply;
      } catch (e) {
        if (gen !== generation.current) return null;
        const text =
          e instanceof NotFoundError
            ? 'That request expired. Ask again.'
            : friendlyAssistantError(e);
        push({ role: 'assistant', text, error: true });
        return null;
      } finally {
        if (gen === generation.current) setBusy(false);
      }
    },
    [busy, conversationId, patch, push],
  );

  const cancel = useCallback(
    (entryId: number) => {
      patch(entryId, { resolved: 'cancelled' });
      push({ role: 'assistant', text: 'Okay, nothing was changed.' });
    },
    [patch, push],
  );

  const clear = useCallback(() => setEntries([]), []);

  return {
    entries, busy, send, confirm, cancel, clear,
    loading, loadError, hasEarlier: earlierCursor !== null, loadEarlier,
  };
}
