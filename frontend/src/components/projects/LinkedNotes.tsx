import { Link } from 'react-router-dom';
import { noteCardFacts } from '@forge/sdk';
import { useProjectNotes } from '@forge/sdk-react';

/**
 * The owner's notes linked to this project (AC-16), on the project page. Only rendered
 * for the signed-in owner; the server never returns another user's notes anyway.
 */
export function LinkedNotes({ projectId }: { projectId: number }) {
  const { notes, loading, error, hasMore, loadMore } = useProjectNotes(projectId, true);
  return (
    <section aria-labelledby="linked-notes-h" className="mb-6">
      <div className="flex items-baseline justify-between mb-2">
        <h2 id="linked-notes-h" className="text-sm font-semibold text-text-primary">Notes</h2>
        <Link to={`/notes?project=${projectId}`} className="text-xs text-accent hover:underline">
          Open in Notes
        </Link>
      </div>
      {error ? (
        <p className="text-sm text-error">{error}</p>
      ) : notes.length === 0 ? (
        <p className="text-sm text-text-muted">{loading ? 'Loading…' : 'No notes linked to this project yet.'}</p>
      ) : (
        <ul className="divide-y divide-border-subtle border border-border-default rounded-lg overflow-hidden">
          {notes.map((n) => {
            const { title, kindLabel, date } = noteCardFacts(n);
            return (
              <li key={n.id}>
                <Link
                  to={`/notes/${n.id}?project=${projectId}`}
                  className="flex items-baseline gap-2 px-3 py-2 bg-surface-primary hover:bg-surface-tertiary"
                >
                  <span className="flex-1 min-w-0 truncate text-sm text-text-primary">{title}</span>
                  <span className="shrink-0 text-[11px] px-1.5 py-0.5 rounded bg-surface-tertiary text-text-muted">
                    {kindLabel}
                  </span>
                  <span className="shrink-0 text-xs text-text-muted tabular-nums">{date}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && (
        <button type="button" onClick={loadMore} className="mt-2 text-xs text-accent">
          Load more
        </button>
      )}
    </section>
  );
}
