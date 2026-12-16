import { notesApi } from './notes.ts';
import { reportNeighbours } from '../core/reports.ts';
import type { ReportNeighbours } from '../core/reports.ts';
import type { Note } from '../types/note.ts';

const PAGE = 100;
const MAX_PAGES = 5;

/**
 * Previous (older) and next (newer) report around `id` (AC-56), for the
 * reader on web and phone. Loads the Reports list newest first, a page at a
 * time, until `id` and the report after it are loaded (at most 500 reports).
 */
export async function loadReportNeighbours(id: number): Promise<ReportNeighbours> {
  const all: Note[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await notesApi.list({ kind: 'report', limit: PAGE, ...(cursor ? { cursor } : {}) });
    all.push(...data.notes);
    const i = all.findIndex((n) => n.id === id);
    if (i >= 0 && i + 1 < all.length) break;
    if (!data.hasMore || !data.nextCursor) break;
    cursor = data.nextCursor;
  }
  return reportNeighbours(all, id);
}
