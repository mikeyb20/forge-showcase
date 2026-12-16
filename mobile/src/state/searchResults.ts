import { noteKindLabel } from '@forge/sdk';
import type { NoteKind, NoteSearchPage, NoteSearchParams, SearchNote, SearchResults } from '@forge/sdk';
import type { DeeplinkTarget } from './deeplink.ts';

export const SEARCH_TABS = [
  { id: 'all', label: 'All' },
  { id: 'projects', label: 'Projects' },
  { id: 'files', label: 'Files' },
  { id: 'notes', label: 'Notes' },
  { id: 'users', label: 'Users' },
  { id: 'messages', label: 'Messages' },
] as const;

export type SearchType = (typeof SEARCH_TABS)[number]['id'];

export const SEARCH_MIN_QUERY_LEN = 2;

/** True once the (trimmed) query is long enough to issue a search. */
export function hasValidSearchQuery(q: string): boolean {
  return q.trim().length >= SEARCH_MIN_QUERY_LEN;
}

/** True when there are no results to show (null, or every category empty). */
export function isSearchResultsEmpty(r: SearchResults | null): boolean {
  if (r === null) return true;
  return !(
    r.projects?.length ||
    r.files?.length ||
    r.notes?.length ||
    r.users?.length ||
    r.messages?.length
  );
}

// Cross-stack nav targets for the result kinds mobile can reach. These feed the
// already-tested navigateToTarget; User results have no mobile destination.
export function fileResultTarget(fileId: number): DeeplinkTarget {
  return { stack: 'Files', screen: 'FileDetail', params: { fileId } };
}

export function messageResultTarget(channelId: number): DeeplinkTarget {
  return { stack: 'Chat', screen: 'MessageThread', params: { channelId } };
}

export function noteResultTarget(noteId: number): DeeplinkTarget {
  return { stack: 'Notes', screen: 'NoteDetail', params: { noteId } };
}

export function projectResultTarget(projectId: number): DeeplinkTarget {
  return { stack: 'Projects', screen: 'ProjectDetail', params: { projectId } };
}

/** Which notes the Notes tab of search covers: active = inbox + filed (the default, AC-28). */
export type NoteSearchState = 'active' | 'inbox' | 'filed' | 'archived' | 'all';

export const NOTE_SEARCH_STATES: readonly { id: NoteSearchState; label: string }[] = [
  { id: 'active', label: 'Inbox and filed' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'filed', label: 'Filed' },
  { id: 'archived', label: 'Archived' },
  { id: 'all', label: 'Everything' },
];

export const NOTE_SEARCH_KINDS: readonly NoteKind[] = ['note', 'idea', 'bookmark', 'howto', 'config', 'report'];

export interface NoteSearchFilter {
  kind: NoteKind | null;
  projectId: number | null;
  state: NoteSearchState;
  /** Every one must be on the note. */
  tags: string[];
}

export const NO_NOTE_FILTER: NoteSearchFilter = { kind: null, projectId: null, state: 'active', tags: [] };

/** The searchApi.searchNotes params for a filter (cursor added by the caller). */
export function noteSearchParams(f: NoteSearchFilter): NoteSearchParams {
  const p: NoteSearchParams = {};
  if (f.kind) p.kind = f.kind;
  if (f.projectId !== null) p.projectId = f.projectId;
  if (f.state === 'all') p.includeArchived = true;
  else if (f.state !== 'active') p.state = f.state;
  if (f.tags.length > 0) p.tags = [...f.tags];
  return p;
}

/** The next page appended to the current one (AC-29); a note already shown is not repeated. */
export function appendNotePage(prev: NoteSearchPage, next: NoteSearchPage): NoteSearchPage {
  const seen = new Set(prev.notes.map((n) => n.id));
  return { ...next, notes: [...prev.notes, ...next.notes.filter((n) => !seen.has(n.id))] };
}

/** "Idea · #rust · #cli": what a note hit is, shown before its snippet (AC-27). */
export function noteHitFacts(n: SearchNote): string {
  return [n.kind ? noteKindLabel(n.kind) : null, ...(n.tags ?? []).map((t) => `#${t}`)]
    .filter(Boolean)
    .join(' · ');
}
