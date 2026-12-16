/** Note list cards on web and phone (F-34, AC-148): the facts each card shows. Pure. */
import type { Note, NoteKind } from '../types/note.ts';
import { notePreview, stripMarkdownSyntax } from './noteFormat.ts';
import { reportDay, stripLeadingTitle } from './reports.ts';
import { noteKindLabel } from './noteFields.ts';

/**
 * The kind label on a card (AC-148). Reuses noteFields' labels, except that an
 * imported report reads "Brief" on the card, as the spec words it.
 */
export function noteCardKindLabel(kind: NoteKind | null | undefined): string {
  if (kind === 'report') return 'Brief';
  return noteKindLabel(kind ?? 'note');
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "Dec 8" this year, "Dec 8, 2025" otherwise; '' when unparsable.
 * Reports use their own day (reportDay); other notes the local day of `iso`.
 * No Intl, so it matches on Hermes.
 */
export function noteShortDate(iso: string, kind: NoteKind, now: Date = new Date()): string {
  let y: number, m: number, d: number;
  if (kind === 'report') {
    const p = reportDay(iso);
    if (!p) return '';
    ({ year: y, month: m, day: d } = p);
  } else {
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return '';
    const t = new Date(ms);
    y = t.getFullYear();
    m = t.getMonth() + 1;
    d = t.getDate();
  }
  const md = `${SHORT_MONTHS[m - 1]} ${d}`;
  return y === now.getFullYear() ? md : `${md}, ${y}`;
}

export interface NoteCardFacts {
  title: string;
  /** One plain-text line from the body, without a repeated title. */
  preview: string;
  kindLabel: string;
  date: string;
}

/** Title, one preview line, kind label and short date (AC-148, AC-149). */
export function noteCardFacts(
  note: Pick<Note, 'title' | 'bodyMd' | 'kind' | 'createdAt' | 'updatedAt'> & { url?: string | null },
  now: Date = new Date(),
): NoteCardFacts {
  const kind = note.kind ?? 'note';
  return {
    title: note.title || 'Untitled',
    // A bookmark with no body shows its link instead.
    preview: notePreview(stripMarkdownSyntax(stripLeadingTitle(note.bodyMd, note.title)) || note.url || '', 120),
    kindLabel: noteCardKindLabel(kind),
    date: noteShortDate(kind === 'report' ? note.createdAt : note.updatedAt, kind, now),
  };
}
