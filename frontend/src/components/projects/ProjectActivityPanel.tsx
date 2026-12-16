import { GitCommit } from 'lucide-react';
import { safeHttpUrl } from '@forge/sdk';
import { useProjectActivity, type ProjectActivityState } from '@forge/sdk-react';
import { formatDateTime, formatRelative } from '../../utils/formatDate.ts';

const MATURITY: Record<string, string> = {
  demo: 'Demo',
  product: 'Real product',
  production: 'In production',
};

/**
 * "Where it's at" and "Next step" (fix-list items 42 and 66): two small cards right under the
 * project's banner, from the automation repo's note for this repo. Nothing while loading or
 * when there is no note; a note error shows in the first card.
 */
export function ProjectStatusCards({ state }: { state: ProjectActivityState }) {
  const { activity } = state;
  if (!activity || !activity.repo) return null;
  const note = activity.note;
  const hasNote = !!note && (!!note.note || !!note.next_step);
  if (!hasNote && !activity.note_error) return null;
  const noteAge = formatRelative(note?.updated_at);
  const label = 'text-xs font-medium uppercase tracking-wider text-text-muted';

  return (
    <section className="mb-5 grid grid-cols-1 sm:grid-cols-2 gap-3" aria-label="Where it's at">
      <div className="p-3 rounded-lg border border-border-default bg-surface-secondary">
        <h2 className={`flex items-center gap-1.5 ${label}`}>
          Where it&apos;s at
          {note?.maturity && (
            <span className="normal-case tracking-normal px-1.5 py-0.5 rounded text-xs font-medium bg-surface-tertiary text-text-secondary">
              {MATURITY[note.maturity] ?? note.maturity}
            </span>
          )}
        </h2>
        {activity.note_error && !hasNote ? (
          <p className="mt-1 text-sm text-text-muted">{activity.note_error}</p>
        ) : (
          <p className="mt-1 text-sm text-text-primary">{note?.note || 'No note yet.'}</p>
        )}
        {noteAge && (
          <p className="mt-1.5 text-xs text-text-muted" title={formatDateTime(note?.updated_at)}>
            Note updated {noteAge}
          </p>
        )}
      </div>
      {note?.next_step && (
        <div className="p-3 rounded-lg border border-border-default bg-surface-secondary">
          <h2 className={label}>Next step</h2>
          <p className="mt-1 text-sm text-text-primary">{note.next_step}</p>
        </div>
      )}
    </section>
  );
}

/** The repo's newest commits (fix-list item 42), with loading and error lines. */
export function ProjectCommits({ state }: { state: ProjectActivityState }) {
  const { activity, loading, error } = state;
  if (loading) {
    return <p className="mb-6 text-sm text-text-muted" role="status">Loading recent activity…</p>;
  }
  if (error) {
    return <p className="mb-6 text-sm text-text-muted" role="alert">{error}</p>;
  }
  if (!activity || !activity.repo) return null;

  return (
    <section className="mb-6" aria-label="Recent commits">
      <h2 className="flex items-center gap-1.5 text-sm font-semibold text-text-primary mb-2">
        <GitCommit size={14} /> Recent commits
        {activity.commits_stale && <span className="text-xs font-normal text-text-muted">(refreshing)</span>}
      </h2>
      {activity.commits_error ? (
        <p className="text-sm text-text-muted">{activity.commits_error}</p>
      ) : !activity.commits || activity.commits.length === 0 ? (
        <p className="text-sm text-text-muted">No commits yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {activity.commits.map((c) => {
            const url = safeHttpUrl(c.url);
            const when = formatRelative(c.date);
            return (
              <li key={c.sha} className="text-sm min-w-0">
                {url ? (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-text-primary hover:text-accent break-words"
                  >
                    {c.message || c.sha.slice(0, 7)}
                  </a>
                ) : (
                  <span className="text-text-primary break-words">{c.message}</span>
                )}
                <span className="block text-xs text-text-muted" title={formatDateTime(c.date)}>
                  {[c.sha.slice(0, 7), c.author, when].filter(Boolean).join(' · ')}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/**
 * "Where it's at" on the owner's project page (fix-list item 42): the automation repo's
 * note and next step for this repo, then its newest commits. Owner only; the server
 * refuses anyone else, so this is only rendered for the owner. The detail page uses the two
 * parts separately (fix 66: cards under the banner, commits in Overview).
 */
export function ProjectActivityPanel({ projectId }: { projectId: number }) {
  const state = useProjectActivity(projectId, true);
  return (
    <>
      <ProjectStatusCards state={state} />
      <ProjectCommits state={state} />
    </>
  );
}
