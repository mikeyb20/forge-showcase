import type { NoteKind, NoteListParams, NoteState } from '@forge/sdk';

/** Which list the Notes stack shows: all items, the Reports list (AC-52) or the Inbox (AC-06). */
export type NoteListMode = 'notes' | 'reports' | 'inbox';

export function noteListMode(routeName: string, kind?: NoteKind): NoteListMode {
  if (routeName === 'Inbox') return 'inbox';
  return kind === 'report' ? 'reports' : 'notes';
}

/**
 * The list query for a mode (cursor added by the caller). The Inbox asks the server for
 * state=inbox, which returns only the caller's inbox items, newest first (AC-06). Picked
 * tag filters narrow Notes and the Inbox to items with all of them (AC-11); Reports
 * ignore them.
 */
export function noteListQuery(
  mode: NoteListMode,
  tags: readonly string[] = [],
): Pick<NoteListParams, 'kind' | 'state' | 'tags'> {
  if (mode === 'reports') return { kind: 'report' };
  const withTags = tags.length > 0 ? { tags: [...tags] } : {};
  if (mode === 'inbox') return { state: 'inbox', ...withTags };
  return withTags;
}

export const NOTE_LIST_COPY: Record<NoteListMode, { title: string; empty: string; emptyHint: string }> = {
  notes: { title: 'Notes', empty: 'No notes yet', emptyHint: 'Create your first note.' },
  reports: {
    title: 'Reports',
    empty: 'No reports yet',
    emptyHint: 'Briefs appear here after an import check.',
  },
  inbox: { title: 'Inbox', empty: 'Inbox is clear', emptyHint: 'New captures land here to sort.' },
};

/** New items made from the Inbox start in the inbox; elsewhere the server default (filed). */
export function newNoteState(mode: NoteListMode): Extract<NoteState, 'inbox'> | undefined {
  return mode === 'inbox' ? 'inbox' : undefined;
}
