// E14 on the phone: a note edit is saved on top of the copy it was loaded from. The server
// refuses the save when the note was saved elsewhere since (NoteConflictError, PR 220 round
// 2); the edit screen then shows "Changed on another device" with Keep mine / Load theirs,
// the same words as the web's NoteEditor.
import { NoteConflictError, notesApi, type Note, type NoteKind, type UpdateNoteRequest } from '@forge/sdk';

/** The edit screen's fields. */
export interface NoteForm {
  title: string;
  bodyMd: string;
  kind: NoteKind;
  /** '' for no link. */
  url: string;
  projectId: number | null;
  tags: string[];
}

/** The form showing a note as saved (Load theirs uses it too). */
export function noteFormOf(n: Note): NoteForm {
  return { title: n.title, bodyMd: n.bodyMd, kind: n.kind, url: n.url ?? '', projectId: n.projectId, tags: n.tags };
}

export type NoteSaveOutcome =
  | { kind: 'saved'; note: Note }
  /** Saved elsewhere since `base`: `theirs` is that save. */
  | { kind: 'conflict'; theirs: Note }
  | { kind: 'error'; message: string };

/**
 * Save an edit based on the copy saved at `base` (its updatedAt). Keep mine calls this again
 * with the other copy's updatedAt as `base`. No base: last save wins (older servers' way).
 */
export async function saveNoteEdit(
  id: number,
  form: NoteForm,
  base: string | undefined,
  update: (id: number, data: UpdateNoteRequest) => Promise<Note> = (i, d) => notesApi.update(i, d),
): Promise<NoteSaveOutcome> {
  const link = form.url.trim();
  try {
    const note = await update(id, {
      title: form.title.trim(),
      bodyMd: form.bodyMd,
      kind: form.kind,
      url: link || null,
      projectId: form.projectId,
      tags: form.tags,
      ...(base ? { baseUpdatedAt: base } : {}),
    });
    return { kind: 'saved', note };
  } catch (e) {
    if (e instanceof NoteConflictError) return { kind: 'conflict', theirs: e.current };
    return { kind: 'error', message: e instanceof Error && e.message ? e.message : 'Failed to save note' };
  }
}
