import { getApiClient } from '../configure.ts';
import { ConflictError } from '../errors.ts';
import type {
  Note,
  NoteKind,
  NoteState,
  NoteListParams,
  NoteListResponse,
  CreateNoteRequest,
  UpdateNoteRequest,
} from '../types/note.ts';

interface RawNote {
  id: number;
  owner_id: number;
  title: string;
  body_md: string;
  // Absent only from servers older than migration 020.
  kind?: NoteKind;
  state?: NoteState;
  url?: string | null;
  source?: string | null;
  project_id?: number | null;
  tags?: string[];
  created_at: string;
  updated_at: string;
}

function mapNote(r: RawNote): Note {
  return {
    id: r.id,
    ownerId: r.owner_id,
    title: r.title,
    bodyMd: r.body_md,
    kind: r.kind ?? 'note',
    state: r.state ?? 'filed',
    url: r.url ?? null,
    source: r.source ?? null,
    projectId: r.project_id ?? null,
    tags: r.tags ?? [],
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

interface RawNoteList {
  notes: RawNote[];
  has_more: boolean;
  next_cursor?: string;
}

// Hub fields in their wire names; undefined is left out, null is sent to clear.
function hubFields(d: CreateNoteRequest | UpdateNoteRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (d.kind !== undefined) body.kind = d.kind;
  if (d.state !== undefined) body.state = d.state;
  if (d.url !== undefined) body.url = d.url;
  if (d.projectId !== undefined) body.project_id = d.projectId;
  if (d.tags !== undefined) body.tags = d.tags;
  return body;
}

const NOTE_CONFLICT = 'note_conflict';

/** E14: the note was saved elsewhere since this client loaded it; `current` is that save. */
export class NoteConflictError extends ConflictError {
  readonly current: Note;

  constructor(message: string, current: Note) {
    super(message, NOTE_CONFLICT);
    this.name = 'NoteConflictError';
    this.current = current;
  }
}

export const notesApi = {
  async list(params: NoteListParams = {}): Promise<NoteListResponse> {
    const q = new URLSearchParams();
    if (params.limit) q.set('limit', String(params.limit));
    if (params.cursor) q.set('cursor', params.cursor);
    if (params.kind) q.set('kind', params.kind);
    if (params.state) q.set('state', params.state);
    if (params.projectId !== undefined) q.set('project_id', String(params.projectId));
    if (params.includeArchived) q.set('include_archived', 'true');
    for (const tag of params.tags ?? []) q.append('tag', tag);
    const qs = q.toString();
    const data = await getApiClient().get<RawNoteList>(`/api/v1/notes${qs ? `?${qs}` : ''}`);
    return {
      notes: data.notes.map(mapNote),
      hasMore: data.has_more,
      nextCursor: data.next_cursor ?? null,
    };
  },

  async get(id: number): Promise<Note> {
    return mapNote(await getApiClient().get<RawNote>(`/api/v1/notes/${id}`));
  },

  async create(data: CreateNoteRequest): Promise<Note> {
    const body: Record<string, unknown> = { title: data.title, ...hubFields(data) };
    if (data.bodyMd !== undefined) body.body_md = data.bodyMd;
    if (data.source !== undefined) body.source = data.source;
    return mapNote(await getApiClient().post<RawNote>('/api/v1/notes', body));
  },

  /** Throws NoteConflictError when `baseUpdatedAt` is given and the note changed since (E14). */
  async update(id: number, data: UpdateNoteRequest): Promise<Note> {
    const body: Record<string, unknown> = hubFields(data);
    if (data.title !== undefined) body.title = data.title;
    if (data.bodyMd !== undefined) body.body_md = data.bodyMd;
    if (data.baseUpdatedAt !== undefined) body.base_updated_at = data.baseUpdatedAt;
    try {
      return mapNote(await getApiClient().put<RawNote>(`/api/v1/notes/${id}`, body));
    } catch (err) {
      if (!(err instanceof ConflictError) || err.errorCode !== NOTE_CONFLICT) throw err;
      // The client keeps only `error` from an error body, so read the note as it is now.
      let current: Note;
      try {
        current = mapNote(await getApiClient().get<RawNote>(`/api/v1/notes/${id}`));
      } catch {
        throw err;
      }
      throw new NoteConflictError(err.message, current);
    }
  },

  /** The caller's notes in state inbox (Home shortcut and nav badge). */
  async inboxCount(): Promise<number> {
    const data = await getApiClient().get<{ count: number }>('/api/v1/notes/inbox/count');
    return data.count;
  },

  async remove(id: number): Promise<void> {
    await getApiClient().del<void>(`/api/v1/notes/${id}`);
  },
};
