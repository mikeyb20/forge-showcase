import { describe, expect, it } from 'vitest';
import type { SearchResults } from '@forge/sdk';
import {
  fileResultTarget,
  hasValidSearchQuery,
  isSearchResultsEmpty,
  messageResultTarget,
  noteResultTarget,
  projectResultTarget,
  SEARCH_TABS,
  NO_NOTE_FILTER,
  appendNotePage,
  noteSearchParams,
  noteHitFacts,
} from './searchResults.ts';

describe('hasValidSearchQuery', () => {
  it('test_hasValidSearchQuery_empty', () => {
    expect(hasValidSearchQuery('')).toBe(false);
  });
  it('test_hasValidSearchQuery_one_char', () => {
    expect(hasValidSearchQuery('a')).toBe(false);
  });
  it('test_hasValidSearchQuery_two_chars', () => {
    expect(hasValidSearchQuery('ab')).toBe(true);
  });
  it('test_hasValidSearchQuery_trims_whitespace', () => {
    expect(hasValidSearchQuery('  a ')).toBe(false);
    expect(hasValidSearchQuery(' ab ')).toBe(true);
  });
});

describe('isSearchResultsEmpty', () => {
  it('test_isSearchResultsEmpty_null', () => {
    expect(isSearchResultsEmpty(null)).toBe(true);
  });
  it('test_isSearchResultsEmpty_all_empty', () => {
    expect(isSearchResultsEmpty({})).toBe(true);
    expect(
      isSearchResultsEmpty({ projects: [], files: [], users: [], messages: [] }),
    ).toBe(true);
  });
  it('test_isSearchResultsEmpty_has_file', () => {
    const r: SearchResults = {
      files: [
        { id: 1, filename: 'a.txt', mime_type: 'text/plain', size_bytes: 10, created_at: 'x' },
      ],
    };
    expect(isSearchResultsEmpty(r)).toBe(false);
  });
  it('test_isSearchResultsEmpty_has_note', () => {
    const r: SearchResults = {
      notes: [{ id: 4, title: 'Groceries', snippet: 'milk eggs', created_at: 'x' }],
    };
    expect(isSearchResultsEmpty(r)).toBe(false);
  });
});

describe('SEARCH_TABS', () => {
  it('test_search_tabs_include_notes', () => {
    expect(SEARCH_TABS.map((t) => t.id)).toEqual([
      'all', 'projects', 'files', 'notes', 'users', 'messages',
    ]);
  });
});

describe('result target builders', () => {
  it('test_result_target_builders', () => {
    expect(fileResultTarget(7)).toEqual({
      stack: 'Files',
      screen: 'FileDetail',
      params: { fileId: 7 },
    });
    expect(messageResultTarget(3)).toEqual({
      stack: 'Chat',
      screen: 'MessageThread',
      params: { channelId: 3 },
    });
    expect(noteResultTarget(5)).toEqual({
      stack: 'Notes',
      screen: 'NoteDetail',
      params: { noteId: 5 },
    });
    expect(projectResultTarget(8)).toEqual({
      stack: 'Projects',
      screen: 'ProjectDetail',
      params: { projectId: 8 },
    });
  });
});

describe('noteSearchParams (AC-28)', () => {
  it('sends nothing for the default filter (inbox and filed, archived hidden)', () => {
    expect(noteSearchParams(NO_NOTE_FILTER)).toEqual({});
  });
  it('sends kind, project, state and tags', () => {
    expect(noteSearchParams({ kind: 'idea', projectId: 3, state: 'inbox', tags: ['rust'] })).toEqual({
      kind: 'idea',
      projectId: 3,
      state: 'inbox',
      tags: ['rust'],
    });
  });
  it('Everything asks for archived too', () => {
    expect(noteSearchParams({ ...NO_NOTE_FILTER, state: 'all' })).toEqual({ includeArchived: true });
  });
});

describe('appendNotePage (AC-29)', () => {
  const n = (id: number) => ({ id, title: `n${id}`, snippet: '', created_at: '2026-12-01T00:00:00Z' });
  it('appends the next page and takes its cursor, without repeats', () => {
    const out = appendNotePage(
      { notes: [n(1), n(2)], hasMore: true, nextCursor: 'a' },
      { notes: [n(2), n(3)], hasMore: false, nextCursor: null },
    );
    expect(out.notes.map((x) => x.id)).toEqual([1, 2, 3]);
    expect(out.hasMore).toBe(false);
    expect(out.nextCursor).toBeNull();
  });
});

describe('noteHitFacts (AC-27)', () => {
  const base = { id: 1, title: 't', snippet: '', created_at: '2026-12-01T00:00:00Z' };
  it('names the kind and tags', () => {
    expect(noteHitFacts({ ...base, kind: 'idea', tags: ['rust', 'cli'] })).toBe('Idea · #rust · #cli');
  });
  it('is empty for an older server without hub fields', () => {
    expect(noteHitFacts(base)).toBe('');
  });
});
