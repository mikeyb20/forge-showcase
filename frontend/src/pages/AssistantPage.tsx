import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Minimize2, Plus } from 'lucide-react';
import { errorMessage } from '@forge/sdk';
import type { AssistantConversation } from '@forge/sdk';
import { AppShell } from '../components/layout/AppShell.tsx';
import { AssistantChat, useAssistantUsage } from '../components/common/AssistantChat.tsx';
import { AssistantHeaderStatus } from '../components/assistant/AssistantHeaderStatus.tsx';
import { isSpaRoute } from '../components/common/AssistantPanel.tsx';
import { ConversationList } from '../components/assistant/ConversationList.tsx';
import { ListPicker } from '../components/ui/ListPicker.tsx';
import { blankConversation, conversationTitle, useConversations } from '@forge/sdk-react';
import { useAssistantContext } from '../context/AssistantContext.tsx';

const SEARCH_DELAY_MS = 250;

function parseId(raw: string | undefined): number | undefined {
  if (!raw || !/^[1-9]\d{0,9}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n <= 2_147_483_647 ? n : undefined;
}

function chatPath(id: number): string {
  return `/assistant/c/${id}`;
}

/**
 * The Assistant page (F-30): the open conversation, with a chat picker and New chat above it
 * (fix list 22, layout C). The picker holds the saved chats (search, rename, delete, Load
 * more) on every screen width. /assistant/c/:id is one conversation, so it can be bookmarked;
 * /assistant opens the most recent (or starts one). Shrink goes back to the page you came
 * from with the header panel open; the panel's quick chat is separate and not saved.
 */
export function AssistantPage() {
  const { conversationId: rawId } = useParams();
  const activeId = parseId(rawId);
  const { setPanelOpen, returnPath } = useAssistantContext();
  const navigate = useNavigate();
  const [chatBusy, setChatBusy] = useState(false);
  const usage = useAssistantUsage(true, chatBusy);

  const [searchText, setSearchText] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQuery(searchText.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [searchText]);
  const list = useConversations(query);
  const [startError, setStartError] = useState<string | null>(null);

  const open = useCallback(
    (path: string) => {
      if (isSpaRoute(path)) navigate(path);
      else window.location.assign(path);
    },
    [navigate],
  );

  const shrink = useCallback(() => {
    navigate(returnPath && !returnPath.startsWith('/assistant') ? returnPath : '/');
    setPanelOpen(true);
  }, [navigate, returnPath, setPanelOpen]);

  const select = useCallback(
    (id: number) => {
      if (id !== activeId) navigate(chatPath(id));
    },
    [activeId, navigate],
  );

  // New chat: an empty untitled chat already in the list is reused, so repeated clicks don't
  // pile up blank chats.
  const creating = useRef(false);
  const newChat = useCallback(
    async (replace = false) => {
      const blank = blankConversation(list.items);
      if (blank) {
        navigate(chatPath(blank.id), { replace });
        return;
      }
      if (creating.current) return;
      creating.current = true;
      try {
        setStartError(null);
        const c = await list.create();
        navigate(chatPath(c.id), { replace });
      } catch (e) {
        setStartError(errorMessage(e, 'Could not start a new chat.'));
      } finally {
        creating.current = false;
      }
    },
    [list, navigate],
  );

  // /assistant (or a bad id): the most recent chat, or a new one when there are none.
  useEffect(() => {
    if (activeId !== undefined || !list.ready || query) return;
    const latest = list.items[0];
    if (latest) navigate(chatPath(latest.id), { replace: true });
    else void newChat(true);
  }, [activeId, list.ready, list.items, query, navigate, newChat]);

  const onDeleted = useCallback(
    (id: number) => {
      if (id !== activeId) return;
      const next = list.items.find((c) => c.id !== id);
      navigate(next ? chatPath(next.id) : '/assistant', { replace: true });
    },
    [activeId, list.items, navigate],
  );

  const onConversation = useCallback((c: AssistantConversation) => list.upsert(c), [list]);
  const active = list.items.find((c) => c.id === activeId);
  // While a search hides the open chat, the picker keeps showing its title.
  const lastTitle = useRef<{ id: number; title: string } | null>(null);
  if (active) lastTitle.current = { id: active.id, title: conversationTitle(active) };
  const pickerLabel = active
    ? conversationTitle(active)
    : lastTitle.current?.id === activeId && lastTitle.current
      ? lastTitle.current.title
      : 'Chats';

  return (
    <AppShell>
      <section className="h-full flex flex-col" aria-label="Assistant">
        {/* Fix item 58: the header holds only Shrink and, on the right, the model, this month's
            budget and a ⚙ to Settings > Assistant. The page name is already in the top bar. */}
        <div className="flex items-center gap-3 px-4 sm:px-6 py-2 border-b border-border-default">
          <h1 className="sr-only">Assistant</h1>
          <button
            onClick={shrink}
            aria-label="Shrink assistant"
            title="Shrink to the panel"
            className="hidden sm:flex p-1.5 rounded-md text-text-muted hover:bg-surface-tertiary hover:text-text-primary"
          >
            <Minimize2 className="w-4 h-4" />
          </button>
          <div className="ml-auto min-w-0">
            <AssistantHeaderStatus usage={usage} />
          </div>
        </div>

        <div className="flex-1 min-h-0 flex flex-col">
          {/* Layout C: the chat picker and New chat sit above the chat, in its column. */}
          <div className="px-4 pt-4">
            <div className="relative max-w-3xl mx-auto flex items-center gap-2">
              <ListPicker
                label={pickerLabel}
                ariaLabel="Pick a chat"
                panelTestId="assistant-chat-list"
              >
                {(close) => (
                  <ConversationList
                    list={list}
                    activeId={activeId}
                    search={searchText}
                    onSearch={setSearchText}
                    onSelect={(id) => {
                      close();
                      select(id);
                    }}
                    onDeleted={onDeleted}
                  />
                )}
              </ListPicker>
              <button
                type="button"
                onClick={() => void newChat()}
                data-testid="assistant-new-chat"
                className="flex items-center gap-1 shrink-0 px-3 py-1.5 rounded-md border border-border-default text-sm
                           text-text-secondary hover:border-accent hover:text-text-primary transition-colors"
              >
                <Plus className="w-4 h-4" aria-hidden /> New chat
              </button>
            </div>
          </div>
          <div className="flex-1 min-h-0 min-w-0 flex flex-col">
            {startError && (
              <p className="px-4 py-2 text-sm text-error" role="alert">
                {startError}
              </p>
            )}
            {activeId !== undefined && (
              <AssistantChat
                key={activeId}
                size="page"
                onOpen={open}
                conversationId={activeId}
                onConversation={onConversation}
                onBusyChange={setChatBusy}
              />
            )}
          </div>
        </div>
      </section>
    </AppShell>
  );
}
