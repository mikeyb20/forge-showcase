import { useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { Check, Plus, Repeat, RotateCcw, X } from 'lucide-react';
import { tickedToday, todoView } from '@forge/sdk';
import type { Todo, TodoSync, TodoView } from '@forge/sdk';
import type { TodosState } from './useTodos.ts';
import { slotLabel } from './todoSlots.ts';

const MAX_TEXT = 500; // TodoService::kMaxTextChars

const VIEWS: { key: TodoView; label: string; counted: boolean }[] = [
  { key: 'today', label: 'Today', counted: true },
  { key: 'open', label: 'All open', counted: true },
  { key: 'booked', label: 'Booked', counted: true },
  { key: 'done', label: 'Done', counted: false },
  { key: 'cleared', label: 'Cleared', counted: false },
];

const EMPTY: Record<TodoView, string> = {
  today: 'Nothing for today',
  open: 'Nothing on the list',
  booked: 'Nothing booked. Drag a to-do onto a day on the Calendar page.',
  done: 'Nothing done in the last week',
  cleared: 'Nothing cleared in the last 30 days',
};

/**
 * The to-do list with its filter chips (fix list 33): add (one-time unless Repeats is on),
 * tick and untick, clear with Undo, restore from Cleared. Used by the dashboard widget
 * (`size="full"`) and My day (`size="compact"`).
 */
export function TodoList({
  todos,
  size = 'full',
  now = new Date(),
}: {
  todos: TodosState;
  size?: 'full' | 'compact';
  now?: Date;
}) {
  const [view, setView] = useState<TodoView>('today');
  const [draft, setDraft] = useState('');
  const [repeats, setRepeats] = useState(false);
  const [adding, setAdding] = useState(false);
  const compact = size === 'compact';
  const { readOnly, busy, saving } = todos;

  const choose = (v: TodoView) => {
    setView(v);
    if (v === 'done') todos.needDone();
    if (v === 'cleared') todos.needDropped();
  };

  const lists = { open: todos.open, done: todos.done ?? [], dropped: todos.dropped ?? [] };
  const items = todoView(view, lists, now);
  const loadingClosed = (view === 'done' && todos.done === null) || (view === 'cleared' && todos.dropped === null);

  const submit = async () => {
    const text = draft.trim();
    if (!text || adding) return;
    setAdding(true);
    // Fix list 34: the item shows at once; a refused save hands the text back (AC-116).
    if (await todos.add(text, repeats, (back) => setDraft((d) => d || back))) {
      setDraft('');
      setRepeats(false);
    }
    setAdding(false);
  };

  return (
    <div className="flex flex-col gap-2 min-h-0">
      {!readOnly && todos.page && (
        <div>
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={draft}
              maxLength={MAX_TEXT}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void submit()}
              disabled={adding}
              placeholder={adding ? 'Adding…' : 'Add a to-do…'}
              aria-label="New to-do"
              className="flex-1 min-w-0 px-3 py-1.5 text-sm bg-surface-primary border border-border-default rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50"
            />
            <button
              type="button"
              onClick={() => void submit()}
              disabled={adding || !draft.trim()}
              className="p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-secondary disabled:opacity-50"
              aria-label="Add to-do"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
          <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-text-muted cursor-pointer select-none">
            <input
              type="checkbox"
              checked={repeats}
              onChange={(e) => setRepeats(e.target.checked)}
              className="h-3 w-3 accent-accent"
            />
            <Repeat className="w-3 h-3" /> Repeats (stays on the list when ticked)
          </label>
        </div>
      )}

      <div role="group" aria-label="Show" className="flex flex-wrap gap-1">
        {VIEWS.map((v) => {
          const count = v.counted ? todoView(v.key, lists, now).length : null;
          return (
            <button
              key={v.key}
              type="button"
              aria-pressed={view === v.key}
              onClick={() => choose(v.key)}
              className={`px-2 py-0.5 rounded-full border text-[11px] ${
                view === v.key
                  ? 'bg-accent border-accent text-on-accent font-medium'
                  : 'border-border-default text-text-muted hover:text-text-primary'
              }`}
            >
              {v.label}
              {count !== null && todos.page ? ` ${count}${todos.page.hasMore ? '+' : ''}` : ''}
            </button>
          );
        })}
      </div>

      {todos.error && !todos.page ? (
        <p className="text-sm text-text-muted">{todos.error}</p>
      ) : !todos.page || loadingClosed ? (
        <p className="text-sm text-text-muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className={`text-text-muted ${compact ? 'text-xs' : 'text-sm'}`}>{EMPTY[view]}</p>
      ) : (
        <ul className={`overflow-auto space-y-0.5 ${compact ? '' : 'flex-1'}`} aria-label={`To-dos: ${view}`}>
          {items.map((t) => (
            <TodoRow
              key={t.id}
              t={t}
              cleared={view === 'cleared'}
              now={now}
              busy={busy.has(t.id)}
              saving={saving.has(t.id)}
              readOnly={readOnly}
              todos={todos}
            />
          ))}
        </ul>
      )}

      {todos.undo && !readOnly && (
        <div role="status" className="flex items-center gap-2 px-2 py-1 rounded bg-surface-secondary text-xs text-text-secondary">
          <span className="flex-1 min-w-0 truncate">
            {todos.undo.label}: {todos.undo.item.text}
          </span>
          <button
            type="button"
            onClick={() => void todos.undoLast()}
            disabled={busy.has(todos.undo.item.id)}
            className="flex items-center gap-1 px-2 py-0.5 rounded text-accent hover:bg-surface-tertiary disabled:opacity-50"
          >
            <RotateCcw className="w-3 h-3" /> Undo
          </button>
        </div>
      )}
      {readOnly && (
        <p className="text-[11px] text-text-muted">Read-only here: changes need the server's automation clone.</p>
      )}
      {todos.page?.sync && <TodoSyncNote sync={todos.page.sync} />}
      {todos.error && todos.page && <TodoError todos={todos} />}
    </div>
  );
}

function changes(n: number): string {
  return n === 1 ? '1 change' : `${n} changes`;
}

/**
 * Fix list 41: where the automation owner's list stands with the automation repo. Every
 * change is already saved in Forge; this only says whether the repo (the briefs, the
 * Personal Automation chat) has it yet.
 */
function syncNoteText(sync: TodoSync): string | null {
  const ago = sync.syncedAt ? formatDistanceToNow(new Date(sync.syncedAt), { addSuffix: true }) : null;
  switch (sync.state) {
    case 'synced':
      return ago ? `Synced with the automation repo ${ago}` : 'Synced with the automation repo';
    case 'pending':
      return `Saved. Sending ${changes(sync.pending)} to the automation repo`;
    case 'offline':
      return sync.pending > 0
        ? `Saved in Forge. ${changes(sync.pending)} will sync when the automation repo is reachable${ago ? ` (last synced ${ago})` : ''}`
        : `The automation repo can't be reached${ago ? `; last synced ${ago}` : ''}`;
    case 'needs_review':
      return `Saved in Forge. Sync is paused until an admin approves the automation repo's new to-do script in Settings > Admin > Server config${sync.pending > 0 ? ` (${changes(sync.pending)} waiting)` : ''}`;
    case 'off':
      return null;
  }
}

function TodoSyncNote({ sync }: { sync: TodoSync }) {
  const text = syncNoteText(sync);
  if (!text) return null;
  return (
    <p
      data-testid="todos-sync"
      title={sync.error ?? undefined}
      className={`text-[11px] ${sync.state === 'offline' || sync.state === 'needs_review' ? 'text-warning' : 'text-text-muted'}`}
    >
      {text}
    </p>
  );
}

/** A failed save's message, with Retry (fix list 34). Shared with the Calendar page. */
export function TodoError({ todos, className = 'text-[11px]' }: { todos: TodosState; className?: string }) {
  return (
    <p role="alert" className={`flex items-center gap-2 text-error ${className}`}>
      <span className="min-w-0">{todos.error}</span>
      {todos.retry && (
        <button
          type="button"
          onClick={() => todos.retry?.()}
          className="flex-shrink-0 px-1.5 py-0.5 rounded text-accent hover:bg-surface-tertiary"
        >
          Retry
        </button>
      )}
    </p>
  );
}

function TodoRow({
  t, cleared, now, busy, saving = false, readOnly, todos,
}: {
  t: Todo;
  cleared: boolean;
  now: Date;
  /** A new item not saved yet: nothing can be done to it until it has its real id. */
  busy: boolean;
  /** A change to it is still saving (fix list 34). */
  saving?: boolean;
  readOnly: boolean;
  todos: TodosState;
}) {
  const ticked = tickedToday(t, now);
  const closedDone = t.status === 'done' && !ticked;
  return (
    <li className={`group flex items-start gap-2 px-1 py-0.5 rounded hover:bg-surface-secondary ${busy ? 'opacity-50' : ''}`}>
      {!readOnly && !cleared && !closedDone && (
        <button
          type="button"
          role="checkbox"
          aria-checked={ticked}
          onClick={() => void todos.toggle(t, now)}
          disabled={busy}
          className={`mt-0.5 flex-shrink-0 w-4 h-4 rounded border flex items-center justify-center ${
            ticked
              ? 'border-accent bg-accent text-on-accent'
              : 'border-border-default text-text-muted hover:border-accent hover:text-accent'
          }`}
          aria-label={ticked ? `Untick: ${t.text}` : `Done: ${t.text}`}
          title={ticked ? 'Ticked today. Click to take the tick back.' : undefined}
        >
          <Check className={`w-3 h-3 ${ticked ? '' : 'opacity-0 group-hover:opacity-100'}`} />
        </button>
      )}
      <span
        className={`flex-1 min-w-0 text-sm break-words ${
          ticked || cleared || closedDone ? 'text-text-muted line-through' : 'text-text-primary'
        }`}
      >
        {t.text}
      </span>
      <span className="flex-shrink-0 flex items-center gap-1 text-[10px]">
        {saving && (
          <span
            role="status"
            aria-label={`Saving: ${t.text}`}
            title="Saving"
            className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse"
          />
        )}
        {t.status === 'scheduled' && (
          <span className="px-1.5 py-0.5 rounded bg-accent/15 text-accent">{slotLabel(t, now)}</span>
        )}
        {!t.once && (
          <span className="text-text-muted" title={t.doneCount > 0 ? 'Repeats. Times done' : 'Repeats'}>
            <Repeat className="inline w-3 h-3" />
            {t.doneCount > 0 ? ` ×${t.doneCount}` : ''}
          </span>
        )}
        {t.stale && !cleared && <span className="px-1.5 py-0.5 rounded bg-warning/15 text-warning">stale</span>}
        {cleared && <span className="text-text-muted">{t.status === 'done' ? 'done' : 'cleared'}</span>}
        {!readOnly && cleared && (
          <button
            type="button"
            onClick={() => void todos.restore(t)}
            disabled={busy}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-accent hover:bg-surface-tertiary disabled:opacity-50"
            aria-label={`Restore: ${t.text}`}
          >
            <RotateCcw className="w-3 h-3" /> Restore
          </button>
        )}
        {!readOnly && closedDone && (
          <button
            type="button"
            onClick={() => void todos.restore(t)}
            disabled={busy}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded text-accent hover:bg-surface-tertiary disabled:opacity-50"
            aria-label={`Put back: ${t.text}`}
          >
            <RotateCcw className="w-3 h-3" /> Put back
          </button>
        )}
        {!readOnly && !cleared && t.status !== 'done' && (
          <button
            type="button"
            onClick={() => void todos.drop(t)}
            disabled={busy}
            className="p-0.5 text-text-muted hover:text-error opacity-60 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100"
            aria-label={`Clear: ${t.text}`}
            title="Clear from the list (you can put it back)"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </span>
    </li>
  );
}
