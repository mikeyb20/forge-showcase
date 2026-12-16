import { isHttpUrl } from '@forge/sdk';
import type { CreateNoteRequest } from '@forge/sdk';

const MAX_TITLE = 255; // NoteService::MAX_TITLE

/**
 * What one line typed into a web capture box becomes (AC-25, AC-26): an inbox item
 * from the web; a link is a bookmark; text past the title limit is kept as the body.
 */
export function captureRequest(text: string): CreateNoteRequest {
  const line = text.trim();
  const base = { title: line.slice(0, MAX_TITLE), state: 'inbox' as const, source: 'web' as const };
  if (isHttpUrl(line) && line.length <= 2048) return { ...base, kind: 'bookmark', url: line };
  return line.length > MAX_TITLE ? { ...base, bodyMd: line } : base;
}
