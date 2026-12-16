import { getApiClient } from '../configure.ts';
import type { NoteKind, NoteState } from '../types/note.ts';

export interface SearchResults {
  projects?: SearchProject[];
  files?: SearchFile[];
  users?: SearchUser[];
  messages?: SearchMessage[];
  notes?: SearchNote[];
}

export interface SearchProject {
  id: number;
  title: string;
  description_md: string | null;
  is_public: boolean;
  is_featured: boolean;
  owner_username: string;
  created_at: string;
}

export interface SearchFile {
  id: number;
  filename: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export interface SearchUser {
  id: number;
  username: string;
  display_name: string | null;
  avatar_path: string | null;
}

export interface SearchMessage {
  id: number;
  content: string;
  channel_id: number;
  sender_username: string;
  created_at: string;
}

export interface SearchNote {
  id: number;
  title: string;
  snippet: string;
  created_at: string;
  // Hub fields (M-12); absent from servers before it.
  kind?: NoteKind;
  state?: NoteState;
  project_id?: number | null;
  tags?: string[];
}

/** Narrowing for note search (AC-28): the same filters as the Notes list. */
export interface NoteSearchParams {
  kind?: NoteKind;
  state?: NoteState;
  projectId?: number;
  includeArchived?: boolean;
  /** Every one must be on the note (any case). */
  tags?: string[];
  /** 1-50, default 20. */
  limit?: number;
  /** next_cursor from the previous page (AC-29). */
  cursor?: string;
}

export interface NoteSearchPage {
  notes: SearchNote[];
  hasMore: boolean;
  nextCursor: string | null;
}

export const searchApi = {
  search(query: string, type = 'all', limit = 20): Promise<SearchResults> {
    const params = new URLSearchParams({ q: query, type, limit: String(limit) });
    return getApiClient().get(`/api/v1/search?${params.toString()}`);
  },

  /** Notes only, filtered and paged by cursor (keyset on rank, then id). */
  async searchNotes(query: string, p: NoteSearchParams = {}): Promise<NoteSearchPage> {
    const q = new URLSearchParams({ q: query, type: 'notes', limit: String(p.limit ?? 20) });
    if (p.kind) q.set('kind', p.kind);
    if (p.state) q.set('state', p.state);
    if (p.projectId !== undefined) q.set('project_id', String(p.projectId));
    if (p.includeArchived) q.set('include_archived', 'true');
    for (const tag of p.tags ?? []) q.append('tag', tag);
    if (p.cursor) q.set('cursor', p.cursor);
    const data = await getApiClient().get<{ notes: SearchNote[]; has_more?: boolean; next_cursor?: string }>(
      `/api/v1/search?${q.toString()}`,
    );
    return { notes: data.notes ?? [], hasMore: data.has_more ?? false, nextCursor: data.next_cursor ?? null };
  },
};
