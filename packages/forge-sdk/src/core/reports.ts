import type { Note } from '../types/note.ts';

/**
 * Report (imported brief) helpers shared by web and phone (F-16).
 *
 * Imported notes carry `source` "automation:{kind}" and are read-only in the
 * UI (AC-57). A report's `createdAt` is 00:00 of the file's date in the
 * import time zone (America/Toronto), so its day is read from that instant.
 */

export function isImportedNote(note: Pick<Note, 'source'>): boolean {
  return typeof note.source === 'string' && note.source.startsWith('automation:');
}

const SOURCE_LABELS: Record<string, string> = {
  brief: 'Daily brief',
  'weekend-brief': 'Weekend brief',
  dispatch: 'Dispatch',
};

/** "Daily brief", "Weekend brief", else "Report". */
export function reportKindLabel(source: string | null | undefined): string {
  if (!source || !source.startsWith('automation:')) return 'Report';
  return SOURCE_LABELS[source.slice('automation:'.length)] ?? 'Report';
}

export interface DayParts {
  year: number;
  /** 1-12 */
  month: number;
  day: number;
}

/**
 * The calendar day a report belongs to. Midnight in any zone from UTC-12 to
 * UTC+11 lies within 12 hours of noon UTC on the same date, so adding 12 hours
 * and reading the UTC date gives that day without time-zone data (Hermes on
 * older Android lacks full Intl). Null for an unparsable date.
 */
export function reportDay(createdAt: string): DayParts | null {
  const ms = Date.parse(createdAt);
  if (Number.isNaN(ms)) return null;
  const d = new Date(ms + 12 * 3600 * 1000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "Tuesday, December 8, 2026"; '' for an unparsable date. */
export function formatReportDate(createdAt: string): string {
  const p = reportDay(createdAt);
  if (!p) return '';
  const weekday = WEEKDAYS[new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()];
  return `${weekday}, ${MONTHS[p.month - 1]} ${p.day}, ${p.year}`;
}

/** True when the report is for the given local day (default: today on this device). */
export function isReportForDay(createdAt: string, now: Date = new Date()): boolean {
  const p = reportDay(createdAt);
  if (!p) return false;
  return p.year === now.getFullYear() && p.month === now.getMonth() + 1 && p.day === now.getDate();
}

export interface ReportNeighbours {
  /** The next newer report (Next), or null at the newest. */
  newer: Note | null;
  /** The next older report (Previous), or null at the oldest loaded. */
  older: Note | null;
}

/**
 * Neighbours of `id` in a newest-first list (AC-56). Previous = older,
 * Next = newer, matching the reader's "‹ Previous · Next ›".
 */
export function reportNeighbours(newestFirst: readonly Note[], id: number): ReportNeighbours {
  const i = newestFirst.findIndex((n) => n.id === id);
  if (i < 0) return { newer: null, older: null };
  return {
    newer: newestFirst[i - 1] ?? null,
    older: newestFirst[i + 1] ?? null,
  };
}

/**
 * "Today's brief" card (AC-58): the newest report when it is for today, else
 * null so the card says when the last check ran.
 */
export function todaysReport(newestFirst: readonly Note[], now: Date = new Date()): Note | null {
  const latest = newestFirst[0];
  return latest && isReportForDay(latest.createdAt, now) ? latest : null;
}

/** "Last checked 05:20" today, else "Last checked Dec 7, 05:20"; '' when never. */
export function formatLastChecked(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `Last checked ${hh}:${mm}`;
  return `Last checked ${(MONTHS[d.getMonth()] ?? '').slice(0, 3)} ${d.getDate()}, ${hh}:${mm}`;
}

/**
 * Drop a first line "# Title" that repeats the reader's own title, so the
 * title is not shown twice. Other bodies come back unchanged.
 */
export function stripLeadingTitle(bodyMd: string, title: string): string {
  const m = /^\uFEFF?[ \t]*#[ \t]+(.+?)[ \t#]*(\r?\n|$)/.exec(bodyMd);
  if (m && (m[1] ?? '').trim() === title.trim()) return bodyMd.slice(m[0].length).replace(/^\s+/, '');
  return bodyMd;
}
