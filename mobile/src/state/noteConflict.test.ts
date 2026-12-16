import { describe, expect, test, vi } from 'vitest';
import { NetworkError, NoteConflictError, type Note, type UpdateNoteRequest } from '@forge/sdk';
import { noteFormOf, saveNoteEdit, type NoteForm } from './noteConflict.ts';

function note(over: Partial<Note> = {}): Note {
  return {
    id: 7, ownerId: 1, title: 'Shopping', bodyMd: 'milk', kind: 'note', state: 'filed', url: null,
    source: null, projectId: null, tags: ['home'], createdAt: '2026-12-15T10:00:00Z',
    updatedAt: '2026-12-15T10:00:00Z', ...over,
  };
}
const form: NoteForm = { title: ' Shopping ', bodyMd: 'milk, eggs', kind: 'note', url: '', projectId: null, tags: ['home'] };

describe('E14 phone: a save based on an old copy of the note', () => {
  test('Notes: stale save shows the conflict choice (E14)', async () => {
    const theirs = note({ bodyMd: 'milk, bread', updatedAt: '2026-12-15T10:05:00Z' });
    const update = vi.fn(async (_id: number, _d: UpdateNoteRequest): Promise<Note> => {
      throw new NoteConflictError('Changed on another device', theirs);
    });
    const out = await saveNoteEdit(7, form, '2026-12-15T10:00:00Z', update);
    // The phone sends the copy it loaded, so the server can refuse the stale save.
    expect(update).toHaveBeenCalledWith(7, {
      title: 'Shopping', bodyMd: 'milk, eggs', kind: 'note', url: null, projectId: null, tags: ['home'],
      baseUpdatedAt: '2026-12-15T10:00:00Z',
    });
    expect(out).toEqual({ kind: 'conflict', theirs });
    // Load theirs: the form shows the other device's version.
    expect(noteFormOf(theirs)).toEqual({ title: 'Shopping', bodyMd: 'milk, bread', kind: 'note', url: '', projectId: null, tags: ['home'] });
  });

  test('Keep mine saves again on top of their copy; a normal save returns the saved note', async () => {
    const saved = note({ bodyMd: 'milk, eggs', updatedAt: '2026-12-15T10:06:00Z' });
    const update = vi.fn(async (_id: number, _d: UpdateNoteRequest): Promise<Note> => saved);
    expect(await saveNoteEdit(7, form, '2026-12-15T10:05:00Z', update)).toEqual({ kind: 'saved', note: saved });
    expect(update.mock.calls[0]?.[1]).toMatchObject({ baseUpdatedAt: '2026-12-15T10:05:00Z' });
  });

  test('other errors are a message, not the conflict choice; no base leaves last-save-wins', async () => {
    const update = vi.fn(async (_id: number, _d: UpdateNoteRequest): Promise<Note> => {
      throw new NetworkError('The server did not answer');
    });
    expect(await saveNoteEdit(7, form, undefined, update)).toEqual({ kind: 'error', message: 'The server did not answer' });
    expect(update.mock.calls[0]?.[1]).not.toHaveProperty('baseUpdatedAt');
  });
});
