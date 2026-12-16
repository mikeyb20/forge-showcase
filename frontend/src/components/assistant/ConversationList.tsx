import { useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Pencil, Search, Trash2 } from 'lucide-react';
import { errorMessage } from '@forge/sdk';
import type { AssistantConversation } from '@forge/sdk';
import { Button } from '../ui/Button.tsx';
import { Modal } from '../ui/Modal.tsx';
import { Spinner } from '../common/Spinner.tsx';
import { PICKER_ITEM, PICKER_SEARCH } from '../ui/ListPicker.tsx';
import { conversationTitle } from '@forge/sdk-react';
import type { ConversationsState } from '@forge/sdk-react';

/**
 * The /assistant page's list of saved chats, shown in the chat picker (fix list 22, layout C):
 * a title search, rename in place, delete after a confirm, and "Load more" for older chats.
 * New chat sits beside the picker on the page.
 */
export function ConversationList({
  list,
  activeId,
  search,
  onSearch,
  onSelect,
  onDeleted,
}: {
  list: ConversationsState;
  activeId: number | undefined;
  search: string;
  onSearch: (text: string) => void;
  onSelect: (id: number) => void;
  onDeleted: (id: number) => void;
}) {
  const [editing, setEditing] = useState<{ id: number; text: string } | null>(null);
  const [deleting, setDeleting] = useState<AssistantConversation | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const saveRename = async () => {
    if (!editing) return;
    const { id, text } = editing;
    const current = list.items.find((c) => c.id === id);
    setEditing(null);
    if (!text.trim() || text.trim() === current?.title) return;
    try {
      setActionError(null);
      await list.rename(id, text.trim());
    } catch (e) {
      setActionError(errorMessage(e, 'Could not rename the chat.'));
    }
  };

  const onEditKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void saveRename();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setEditing(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    const id = deleting.id;
    setBusy(true);
    try {
      setActionError(null);
      await list.remove(id);
      setDeleting(null);
      onDeleted(id);
    } catch (e) {
      setActionError(errorMessage(e, 'Could not delete the chat.'));
      setDeleting(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="p-3 border-b border-border-default">
        <label className="flex items-center gap-2 px-2 py-1.5 rounded-md border border-border-default bg-surface-primary">
          <Search className="w-4 h-4 text-text-muted shrink-0" />
          <input
            {...PICKER_SEARCH}
            type="search"
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search chats"
            aria-label="Search chats"
            maxLength={120}
            className="flex-1 min-w-0 bg-transparent text-sm text-text-primary placeholder:text-text-muted focus:outline-none"
          />
        </label>
      </div>

      <nav className="flex-1 min-h-0 overflow-y-auto p-2" aria-label="Chats">
        {actionError && (
          <p className="text-xs text-error px-2 pb-2" role="alert">
            {actionError}
          </p>
        )}
        {list.error && (
          <p className="text-xs text-error px-2 pb-2" role="alert">
            {list.error}
          </p>
        )}
        {list.ready && list.items.length === 0 && (
          <p className="text-sm text-text-muted px-2 py-3">
            {search.trim() ? 'No chats match.' : 'No chats yet.'}
          </p>
        )}
        <ul className="space-y-0.5">
          {list.items.map((c) => {
            const active = c.id === activeId;
            const title = conversationTitle(c);
            if (editing?.id === c.id) {
              return (
                <li key={c.id} className="px-1 py-1">
                  <input
                    autoFocus
                    value={editing.text}
                    onChange={(e) => setEditing({ id: c.id, text: e.target.value })}
                    onKeyDown={onEditKey}
                    onBlur={() => void saveRename()}
                    maxLength={120}
                    aria-label="Chat title"
                    className="w-full bg-surface-primary border border-accent rounded-md px-2 py-1 text-sm
                               text-text-primary focus:outline-none"
                  />
                </li>
              );
            }
            return (
              <li key={c.id} className="group relative">
                <button
                  {...PICKER_ITEM}
                  type="button"
                  onClick={() => onSelect(c.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`w-full text-left rounded-md pl-2 pr-14 py-1.5 transition-colors ${
                    active ? 'bg-surface-tertiary' : 'hover:bg-surface-tertiary/60'
                  }`}
                >
                  <span className="block text-sm text-text-primary truncate">{title}</span>
                  {c.preview && <span className="block text-xs text-text-muted truncate">{c.preview}</span>}
                </button>
                <div
                  className={`absolute right-1 top-1/2 -translate-y-1/2 flex gap-0.5 ${
                    active ? '' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setEditing({ id: c.id, text: c.title })}
                    aria-label={`Rename ${title}`}
                    title="Rename"
                    className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-elevated"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleting(c)}
                    aria-label={`Delete ${title}`}
                    title="Delete"
                    className="p-1 rounded text-text-muted hover:text-error hover:bg-surface-elevated"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        {list.loading && (
          <div className="flex justify-center py-2">
            <Spinner size="sm" />
          </div>
        )}
        {list.hasMore && !list.loading && (
          <div className="flex justify-center py-2">
            <Button variant="ghost" className="text-xs px-3 py-1" onClick={() => void list.loadMore()}>
              Load more
            </Button>
          </div>
        )}
      </nav>

      <Modal
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete chat?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void confirmDelete()} loading={busy}>
              Delete
            </Button>
          </>
        }
      >
        <p className="text-sm text-text-secondary">
          “{deleting ? conversationTitle(deleting) : ''}” and all its messages will be deleted. This
          can’t be undone.
        </p>
      </Modal>
    </div>
  );
}
