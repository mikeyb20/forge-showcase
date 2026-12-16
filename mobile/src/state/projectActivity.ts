import { safeHttpUrl, type ProjectActivity } from '@forge/sdk';
import { formatRelativeDate } from './relativeDate.ts';

const MATURITY: Record<string, string> = {
  demo: 'Demo',
  product: 'Real product',
  production: 'In production',
};

export interface ActivityView {
  /** null: nothing to show for the note (no note and no note error). */
  note: { text: string; next: string; maturity: string | null; updated: string } | null;
  noteError: string | null;
  commitsMessage: string | null;
  commits: { key: string; title: string; subtitle: string; url: string | null }[];
  stale: boolean;
}

/** Fix-list item 42: what the phone's "Where it's at" section shows. */
export function projectActivityView(a: ProjectActivity, now: Date = new Date()): ActivityView {
  const n = a.note;
  const hasNote = !!n && (!!n.note || !!n.next_step);
  const commits = (a.commits ?? []).map((c) => ({
    key: c.sha,
    title: c.message || c.sha.slice(0, 7),
    subtitle: [c.sha.slice(0, 7), c.author, c.date ? formatRelativeDate(c.date, now) : null]
      .filter(Boolean)
      .join(' · '),
    url: safeHttpUrl(c.url),
  }));
  return {
    note: hasNote && n
      ? {
          text: n.note,
          next: n.next_step,
          maturity: n.maturity ? (MATURITY[n.maturity] ?? n.maturity) : null,
          updated: n.updated_at ? formatRelativeDate(n.updated_at, now) : '',
        }
      : null,
    noteError: hasNote ? null : a.note_error,
    commitsMessage: a.commits_error ?? (commits.length === 0 ? 'No commits yet.' : null),
    commits,
    stale: a.commits_stale,
  };
}
