import { describe, expect, it } from 'vitest';
import {
  PICKABLE_NOTE_KINDS,
  isHttpUrl,
  noteFieldsError,
  noteKindLabel,
  noteStateActions,
  noteStateForAction,
} from './noteFields';

describe('noteFields', () => {
  it('labels every kind; report is not pickable', () => {
    expect(noteKindLabel('howto')).toBe('How-to');
    expect(PICKABLE_NOTE_KINDS).not.toContain('report');
  });

  it('AC-07: inbox items offer File and Archive; filed only Archive; archived only File', () => {
    expect(noteStateActions('inbox')).toEqual(['file', 'archive']);
    expect(noteStateActions('filed')).toEqual(['archive']);
    expect(noteStateActions('archived')).toEqual(['file']);
    expect(noteStateForAction('file')).toBe('filed');
    expect(noteStateForAction('archive')).toBe('archived');
  });

  it('checks the form like the server: title, bookmark link, http(s) only', () => {
    expect(noteFieldsError({ title: ' ', kind: 'note', url: '' })).toBe('Title is required');
    expect(noteFieldsError({ title: 'a', kind: 'bookmark', url: '' })).toBe('A bookmark needs a link');
    expect(noteFieldsError({ title: 'a', kind: 'note', url: 'ftp://x' })).toMatch(/http/);
    expect(noteFieldsError({ title: 'a', kind: 'bookmark', url: 'https://example.com/x' })).toBeNull();
    expect(noteFieldsError({ title: 'a', kind: 'idea', url: '' })).toBeNull();
    expect(isHttpUrl('javascript:alert(1)')).toBe(false);
  });
});
