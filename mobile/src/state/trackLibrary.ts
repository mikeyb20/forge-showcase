import type { LibraryTrackInfo, LibraryTracksResponse } from '@forge/sdk';

export type TrackCursor = { created_at: string; id: number };

/** Page size for the "All tracks" screen. */
export const TRACK_PAGE_SIZE = 50;

/**
 * Append a fetched page to the loaded list, dropping any file already present (a track
 * uploaded between page fetches can shift the window). Pure; keeps first-seen order.
 */
export function mergeTrackPages(
  existing: readonly LibraryTrackInfo[],
  incoming: readonly LibraryTrackInfo[],
): LibraryTrackInfo[] {
  const seen = new Set(existing.map((t) => t.file_id));
  const out = existing.slice();
  for (const t of incoming) {
    if (seen.has(t.file_id)) continue;
    seen.add(t.file_id);
    out.push(t);
  }
  return out;
}

/** Cursor for the next page, or null when the server says there are no more. */
export function nextTrackCursor(res: LibraryTracksResponse): TrackCursor | null {
  return res.has_more && res.next_cursor ? res.next_cursor : null;
}
