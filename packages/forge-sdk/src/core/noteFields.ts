import type { NoteKind, NoteState } from '../types/note';

/**
 * Hub note fields shared by web and phone (F-01, F-02, F-04): kind labels, the kinds a
 * person can pick (report is import-only), triage actions per state, and the form check
 * that mirrors the server's rules (a bookmark needs an http(s) link).
 */

export const NOTE_KIND_LABELS: Readonly<Record<NoteKind, string>> = {
  note: 'Note',
  idea: 'Idea',
  bookmark: 'Bookmark',
  howto: 'How-to',
  config: 'Config',
  report: 'Report',
};

/** Kinds offered in pickers, in display order. `report` comes only from the import. */
export const PICKABLE_NOTE_KINDS: readonly NoteKind[] = ['note', 'idea', 'bookmark', 'howto', 'config'];

export function noteKindLabel(kind: NoteKind): string {
  return NOTE_KIND_LABELS[kind] ?? 'Note';
}

export type NoteStateAction = 'file' | 'archive';

/** File and Archive (AC-07): offered when the note is not already in that state. */
export function noteStateActions(state: NoteState): NoteStateAction[] {
  const out: NoteStateAction[] = [];
  if (state !== 'filed') out.push('file');
  if (state !== 'archived') out.push('archive');
  return out;
}

export function noteStateForAction(action: NoteStateAction): NoteState {
  return action === 'file' ? 'filed' : 'archived';
}

/** True for an absolute http or https URL. */
export function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** The first problem with a note form, or null when it can be saved. */
export function noteFieldsError(f: { title: string; kind: NoteKind; url: string }): string | null {
  if (!f.title.trim()) return 'Title is required';
  const url = f.url.trim();
  if (f.kind === 'bookmark' && !url) return 'A bookmark needs a link';
  if (url && !isHttpUrl(url)) return 'The link must start with http:// or https://';
  return null;
}
