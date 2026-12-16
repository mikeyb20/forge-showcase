import { describe, expect, it } from 'vitest';
import { NOTE_LIST_COPY, newNoteState, noteListMode, noteListQuery } from './noteListMode.ts';

// M-05 (phone): AC-06 Inbox list, AC-51 one Notes list plus the Inbox.
describe('noteListMode', () => {
  it('the Inbox route lists state=inbox (the server scopes it to the caller, newest first)', () => {
    expect(noteListMode('Inbox')).toBe('inbox');
    expect(noteListQuery('inbox')).toEqual({ state: 'inbox' });
  });

  it('the Notes route lists everything by default, and reports with kind=report', () => {
    expect(noteListMode('NoteList')).toBe('notes');
    expect(noteListQuery('notes')).toEqual({});
    expect(noteListMode('NoteList', 'report')).toBe('reports');
    expect(noteListQuery('reports')).toEqual({ kind: 'report' });
  });

  it('Inbox copy and new items start in the inbox', () => {
    expect(NOTE_LIST_COPY.inbox).toMatchObject({ title: 'Inbox', empty: 'Inbox is clear' });
    expect(newNoteState('inbox')).toBe('inbox');
    expect(newNoteState('notes')).toBeUndefined();
  });

  it('AC-11: picked tags narrow Notes and the Inbox, never Reports', () => {
    expect(noteListQuery('inbox', ['rust', 'cli'])).toEqual({ state: 'inbox', tags: ['rust', 'cli'] });
    expect(noteListQuery('notes', ['rust'])).toEqual({ tags: ['rust'] });
    expect(noteListQuery('reports', ['rust'])).toEqual({ kind: 'report' });
  });
});
