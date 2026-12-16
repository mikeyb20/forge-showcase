import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Send } from 'lucide-react';
import {
  assistantApi,
  assistantItems,
  assistantModelLine,
  assistantReplyExpired,
  assistantUsageLine,
} from '@forge/sdk';
import type { AssistantConversation, AssistantPage, AssistantReply, AssistantUsage } from '@forge/sdk';
import { useAssistant } from '@forge/sdk-react';
import type { AssistantEntry, UseAssistantResult } from '@forge/sdk-react';
import type { Track } from '@forge/sdk';
import { useAssistantContext } from '../../context/AssistantContext.tsx';
import {
  CalculationCard,
  CalculatorHandoffCard,
  ChoiceList,
  ReplyFeedback,
  TodoJobLine,
  useAssistantActions,
} from '../assistant/AssistantReplyExtras.tsx';
import type { ReplyEffect } from '../assistant/AssistantReplyExtras.tsx';
import { Button } from '../ui/Button.tsx';
import { Spinner } from './Spinner.tsx';

const SUGGESTIONS = ['What can you do?', "What's on my to-do list?", "Read me today's brief"];

/** Replies that open their page themselves or carry their own button: no "Open …" button. */
const OWN_BUTTON_KINDS = new Set(['navigate', 'calculate', 'calculator_open']);

function ReplyBody({
  entry,
  busy,
  effect,
  onOpen,
  onConfirm,
  onCancel,
  onPlay,
}: {
  entry: AssistantEntry;
  busy: boolean;
  effect?: ReplyEffect | undefined;
  onOpen: (path: string) => void;
  onConfirm: (id: number, token?: string) => void;
  onCancel: (id: number) => void;
  onPlay: (tracks: Track[], fromButton: boolean) => void;
}) {
  const reply = entry.reply;
  const items = reply ? assistantItems(reply) : [];
  const failed = entry.error || reply?.status === 'failed';
  const pending = reply?.status === 'needs_confirmation' && !!reply.confirmToken && !entry.resolved;
  // A saved reply never keeps its one-time token: its confirm card can't be used any more.
  const expired = !!reply && !entry.resolved && assistantReplyExpired(reply);
  const modelLine = reply ? assistantModelLine(reply) : null;

  return (
    <div className="max-w-[85%] space-y-2">
      <p
        className={`text-sm rounded-lg px-3 py-2 whitespace-pre-wrap break-words ${
          failed ? 'bg-error/10 text-error' : 'bg-surface-tertiary text-text-primary'
        }`}
      >
        {entry.text}
      </p>
      {items.length > 0 && (
        <ul className="rounded-lg border border-border-default divide-y divide-border-default">
          {items.map((item, i) => (
            <li key={i}>
              <button
                type="button"
                disabled={!item.route}
                onClick={() => item.route && onOpen(item.route)}
                className="w-full text-left px-3 py-1.5 hover:bg-surface-tertiary disabled:hover:bg-transparent
                           disabled:cursor-default"
              >
                <span className="block text-sm text-text-primary truncate">{item.title}</span>
                {item.subtitle && (
                  <span className="block text-xs text-text-muted truncate">{item.subtitle}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {reply && <CalculationCard reply={reply} onOpen={onOpen} />}
      {reply && <CalculatorHandoffCard reply={reply} onOpen={onOpen} />}
      {reply && (
        <ChoiceList
          reply={reply}
          busy={busy}
          used={!!entry.resolved}
          onPlay={(tracks) => onPlay(tracks, false)}
          onConfirm={(token) => onConfirm(entry.id, token)}
        />
      )}
      {/* A saved reply's to-do change finished long ago: no "Saving…" line to poll. */}
      {reply && !entry.stored && <TodoJobLine reply={reply} />}
      {expired && (
        <p className="text-xs text-text-muted px-1" data-testid="assistant-expired">
          This request has expired. Ask again to do it.
        </p>
      )}
      {effect?.note && <p className="text-xs text-text-muted px-1">{effect.note}</p>}
      {effect?.blockedQueue && (
        <Button className="text-xs px-3 py-1" onClick={() => onPlay(effect.blockedQueue!, true)}>
          Play
        </Button>
      )}
      {reply?.page && !OWN_BUTTON_KINDS.has(String(reply.data?.kind)) && (
        <Button variant="secondary" className="text-xs px-3 py-1" onClick={() => onOpen(reply.page!.path)}>
          Open {reply.page.label}
        </Button>
      )}
      {(modelLine || reply?.requestId) && (
        <div className="flex items-center gap-2 px-1">
          {modelLine && <p className="text-[11px] text-text-muted">{modelLine}</p>}
          {reply && <ReplyFeedback reply={reply} />}
        </div>
      )}
      {pending && (
        <div className="flex gap-2">
          <Button variant="danger" className="text-xs px-3 py-1" disabled={busy} onClick={() => onConfirm(entry.id)}>
            Confirm
          </Button>
          <Button variant="ghost" className="text-xs px-3 py-1" disabled={busy} onClick={() => onCancel(entry.id)}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}

/**
 * The caller's Assistant usage this month (model, spend, budget), fetched when `active` turns on
 * and again after each reply. Null until it loads or when the server can't say.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useAssistantUsage(active: boolean, busyOverride?: boolean): AssistantUsage | null {
  const shared = useAssistantContext();
  const busy = busyOverride ?? shared.busy;
  const [usage, setUsage] = useState<AssistantUsage | null>(null);
  useEffect(() => {
    if (!active || busy) return;
    let live = true;
    assistantApi
      .usage()
      .then((u) => live && setUsage(u))
      .catch(() => live && setUsage(null));
    return () => {
      live = false;
    };
  }, [active, busy]);
  return usage;
}

/**
 * The caller's own Claude spend and budget for the month ("$1.20 of $10"; admins also see
 * everyone's total), refreshed whenever an answer comes in (AC-157).
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useAssistantUsageLine(active: boolean, busyOverride?: boolean): string | null {
  const usage = useAssistantUsage(active, busyOverride);
  return usage ? assistantUsageLine(usage) : null;
}

interface ChatProps {
  size: 'panel' | 'page';
  /** Open an in-app page (or the off-SPA library) from a reply. */
  onOpen: (path: string) => void;
  autoFocus?: boolean;
}

type ChatState = Pick<
  UseAssistantResult,
  'entries' | 'busy' | 'send' | 'confirm' | 'cancel'
> &
  Partial<Pick<UseAssistantResult, 'loading' | 'loadError' | 'hasEarlier' | 'loadEarlier'>> & {
    draft: string;
    setDraft: (text: string) => void;
  };

/**
 * The conversation and the typing box (F-30). The box is multi-line: Enter sends,
 * Shift+Enter makes a new line (AC-133).
 *
 * Without `conversationId` it shows the session's unsaved chat from AssistantContext (the
 * header panel). With one it shows that saved conversation: its stored messages load, and
 * every turn is stored on the server (the /assistant page). Give it `key={conversationId}`
 * so the draft starts empty in each conversation.
 */
export function AssistantChat({
  conversationId,
  onConversation,
  onBusyChange,
  ...props
}: ChatProps & {
  conversationId?: number;
  /** A saved conversation changed (its auto title after the first message). */
  onConversation?: (conversation: AssistantConversation) => void;
  /** The saved conversation's busy flag, for the page's usage line. */
  onBusyChange?: (busy: boolean) => void;
}) {
  if (conversationId === undefined) return <SharedChat {...props} />;
  return (
    <SavedChat
      {...props}
      conversationId={conversationId}
      onConversation={onConversation}
      onBusyChange={onBusyChange}
    />
  );
}

function SharedChat(props: ChatProps) {
  const { entries, busy, send, confirm, cancel, draft, setDraft } = useAssistantContext();
  return <ChatView {...props} chat={{ entries, busy, send, confirm, cancel, draft, setDraft }} />;
}

function SavedChat({
  conversationId,
  onConversation,
  onBusyChange,
  ...props
}: ChatProps & {
  conversationId: number;
  onConversation?: ((conversation: AssistantConversation) => void) | undefined;
  onBusyChange?: ((busy: boolean) => void) | undefined;
}) {
  const chat = useAssistant(onConversation ? { conversationId, onConversation } : { conversationId });
  const [draft, setDraft] = useState('');
  useEffect(() => {
    onBusyChange?.(chat.busy);
  }, [chat.busy, onBusyChange]);
  return <ChatView {...props} chat={{ ...chat, draft, setDraft }} />;
}

function ChatView({ size, onOpen, autoFocus = true, chat }: ChatProps & { chat: ChatState }) {
  const { entries, busy, send, confirm, cancel, draft, setDraft } = chat;
  const lastId = entries.at(-1)?.id;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const full = size === 'page';

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
    // The last entry, not the count: loading earlier messages keeps the place.
  }, [lastId, busy]);

  const actions = useAssistantActions(onOpen);
  const runActions = actions.run;
  const handleReply = useCallback(
    (reply: AssistantReply | null) => {
      // A navigate pick is the whole answer: go there.
      const page: AssistantPage | null | undefined = reply?.data?.kind === 'navigate' ? reply.page : null;
      if (page) onOpen(page.path);
      // M-26 client actions: open the reader, drive this device's player.
      runActions(reply);
    },
    [onOpen, runActions],
  );

  const submit = useCallback(
    async (text: string) => {
      if (!text.trim() || busy) return;
      setDraft('');
      handleReply(await send(text));
    },
    [busy, send, setDraft, handleReply],
  );

  const onSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      void submit(draft);
    },
    [draft, submit],
  );

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
      e.preventDefault();
      void submit(draft);
    },
    [draft, submit],
  );

  return (
    <>
      <div
        className={`flex-1 overflow-y-auto space-y-3 ${full ? 'px-4 sm:px-8 py-6' : 'px-3 py-3 min-h-[8rem]'}`}
      >
        <div className={full ? 'max-w-3xl mx-auto space-y-3' : 'space-y-3'}>
          {chat.hasEarlier && chat.loadEarlier && (
            <div className="flex justify-center">
              <Button variant="ghost" className="text-xs px-3 py-1" onClick={() => void chat.loadEarlier?.()}>
                Load earlier messages
              </Button>
            </div>
          )}
          {chat.loading && (
            <div className="flex items-center gap-2 text-text-muted text-sm" aria-live="polite">
              <Spinner size="sm" /> Loading…
            </div>
          )}
          {chat.loadError && (
            <p className="text-sm text-error" role="alert">
              {chat.loadError}
            </p>
          )}
          {entries.length === 0 && !chat.loading && !chat.loadError && (
            <div className="space-y-2">
              <p className="text-sm text-text-secondary">
                I can open pages, explain Forge, search, handle your notes, events and to-dos, play
                music, convert currencies, work out and plot sums, look things up in the Library and
                change the theme.
              </p>
              <div className="flex flex-wrap gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    onClick={() => void submit(s)}
                    className="text-xs px-2 py-1 rounded-full border border-border-default text-text-secondary
                               hover:bg-surface-tertiary"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {entries.map((entry) =>
            entry.role === 'user' ? (
              <div key={entry.id} className="flex justify-end">
                <p className="max-w-[85%] text-sm rounded-lg px-3 py-2 bg-accent text-on-accent whitespace-pre-wrap break-words">
                  {entry.text}
                </p>
              </div>
            ) : (
              <div key={entry.id} className="flex">
                <ReplyBody
                  entry={entry}
                  busy={busy}
                  effect={entry.reply ? actions.effects.get(entry.reply) : undefined}
                  onOpen={onOpen}
                  onConfirm={(id, token) => void confirm(id, token).then(handleReply)}
                  onCancel={cancel}
                  onPlay={(tracks, fromButton) =>
                    entry.reply && fromButton
                      ? actions.playNow(entry.reply, tracks)
                      : actions.playQueue(null, tracks)
                  }
                />
              </div>
            ),
          )}
          {busy && (
            <div className="flex items-center gap-2 text-text-muted text-sm" aria-live="polite">
              <Spinner size="sm" /> Thinking…
            </div>
          )}
          <div ref={endRef} />
        </div>
      </div>

      <form
        onSubmit={onSubmit}
        className={`border-t border-border-default ${full ? 'px-4 sm:px-8 py-4' : 'p-2'}`}
      >
        <div className={`flex items-end gap-2 ${full ? 'max-w-3xl mx-auto' : ''}`}>
          <textarea
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            maxLength={500}
            rows={full ? 4 : 1}
            placeholder={full ? 'Ask anything…' : 'Ask or tell me what to do'}
            aria-label="Message the assistant"
            className={`flex-1 resize-none bg-surface-primary border border-border-default rounded-md px-3 py-2
                        text-sm text-text-primary placeholder:text-text-muted focus:outline-none
                        focus:border-accent ${full ? 'min-h-[6rem]' : 'max-h-32'}`}
          />
          <button
            type="submit"
            disabled={busy || !draft.trim()}
            aria-label="Send"
            className="p-2 rounded-md bg-accent text-on-accent disabled:opacity-50"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </form>
    </>
  );
}
