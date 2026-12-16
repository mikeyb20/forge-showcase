/** What a note holds (Forge Hub). Imported briefs are `report`. */
export type NoteKind = 'note' | 'idea' | 'bookmark' | 'howto' | 'config' | 'report';
/** Where a note is in triage. Notes made before the hub are `filed`. */
export type NoteState = 'inbox' | 'filed' | 'archived';

export interface Note {
  id: number;
  ownerId: number;
  title: string;
  bodyMd: string;
  kind: NoteKind;
  state: NoteState;
  /** Bookmark link (http or https), else null. */
  url: string | null;
  /** Where it came from: 'share', 'web', 'token:{name}', 'automation:{kind}', or null. */
  source: string | null;
  projectId: number | null;
  /** Tag names, trimmed; compared without case. Empty when untagged. */
  tags: string[];
  /**
   * ISO-8601. For reports this is 00:00 (America/Toronto) of the date in the
   * file name, so reports sort by their day; other notes use the save time.
   */
  createdAt: string;
  updatedAt: string;
}

export interface CreateNoteRequest {
  title: string;
  bodyMd?: string;
  /** Defaults to 'note' on the server. */
  kind?: NoteKind;
  /** Defaults to 'filed'; capture paths pass 'inbox'. */
  state?: NoteState;
  /** http or https; required when kind is 'bookmark'. */
  url?: string | null;
  /** One of the caller's projects. */
  projectId?: number | null;
  /** Up to 32 names of 1-64 characters; case twins are merged. */
  tags?: string[];
  /** Where a signed-in capture came from (D-58). Other values are refused. */
  source?: 'share' | 'web';
}

export interface UpdateNoteRequest {
  title?: string;
  bodyMd?: string;
  kind?: NoteKind;
  state?: NoteState;
  /** null clears the link (refused for a bookmark). */
  url?: string | null;
  /** null clears the project link. */
  projectId?: number | null;
  /** Replaces the whole set; [] removes every tag. */
  tags?: string[];
  /**
   * E14: the note's `updatedAt` as this client loaded it. When given, the server refuses
   * the save (NoteConflictError) if someone saved the note since. Left out: last save wins.
   */
  baseUpdatedAt?: string;
}

export interface NoteListParams {
  limit?: number;
  cursor?: string;
  /** Only notes of this kind, e.g. 'report' for the Reports list. */
  kind?: NoteKind;
  /** Only notes in this state (e.g. 'inbox' for the Inbox view). */
  state?: NoteState;
  /** Only notes linked to this project. */
  projectId?: number;
  /** With no state: show archived notes too (hidden by default). */
  includeArchived?: boolean;
  /** Only notes with every one of these tags (any case). */
  tags?: string[];
}

export interface NoteListResponse {
  notes: Note[];
  hasMore: boolean;
  nextCursor: string | null;
}
