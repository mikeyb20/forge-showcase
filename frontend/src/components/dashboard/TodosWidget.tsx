import { ExternalLink, RefreshCw } from 'lucide-react';
import { safeHttpUrl } from '@forge/sdk';
import { AUTOMATION_REFRESH_MS } from './automationState.ts';
import { TodoList } from '../todos/TodoList.tsx';
import { useTodos } from '../todos/useTodos.ts';

export { UNDO_MS } from '../todos/useTodos.ts';

/**
 * The signed-in user's own to-do list (F-27, fix list 33): filter chips (Today, All open,
 * Booked, Done, Cleared), add (one-time unless Repeats is on), tick and untick, clear with
 * Undo. Every list lives in Forge, so changes are instant; the automation owner's is also
 * synced with the automation repo in the background (fix list 41: the note under the list).
 */
export function TodosWidget() {
  const todos = useTodos({ eagerDone: true, refreshMs: AUTOMATION_REFRESH_MS });
  const data = todos.page;
  const listUrl = safeHttpUrl(data?.artifactUrl);

  return (
    <div className="flex flex-col h-full gap-2">
      <div className="flex items-center justify-between text-xs text-text-muted">
        <span data-testid="todos-count">
          {data ? `${data.items.length}${data.hasMore || data.truncated ? '+' : ''} to do` : ''}
          {data?.stale && (
            <span className="ml-1 text-warning" title="The automation repo could not be reached; changes made there since the last sync may be missing">
              (not updated)
            </span>
          )}
        </span>
        <div className="flex items-center gap-2">
          {listUrl && (
            <a
              href={listUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1 hover:text-text-primary hover:underline"
            >
              Open list <ExternalLink className="w-3 h-3" />
            </a>
          )}
          <button
            onClick={() => void todos.reload(false)}
            disabled={todos.loading}
            className="p-1 hover:text-text-primary disabled:opacity-50"
            aria-label="Refresh to-dos"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${todos.loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>
      <TodoList todos={todos} />
    </div>
  );
}
