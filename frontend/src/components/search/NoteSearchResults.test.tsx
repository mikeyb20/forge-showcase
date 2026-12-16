import { describe, expect, test, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { searchApi } from '@forge/sdk';
import type { SearchNote } from '@forge/sdk';
import { NoteSearchResults } from './NoteSearchResults.tsx';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  searchApi: { search: vi.fn(), searchNotes: vi.fn() },
}));

vi.mock('@forge/sdk-react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk-react')>()),
  useMyProjects: () => [{ id: 3, title: 'Forge' }],
  useTagNames: () => ({ names: ['rust', 'cli'], reload: () => undefined }),
}));

const api = vi.mocked(searchApi);

function hit(id: number, over: Partial<SearchNote> = {}): SearchNote {
  return {
    id,
    title: `Note ${id}`,
    snippet: 'a match',
    created_at: '2026-12-01T00:00:00Z',
    kind: 'idea',
    state: 'filed',
    project_id: null,
    tags: ['rust'],
    ...over,
  } as SearchNote;
}

function show() {
  render(
    <MemoryRouter>
      <NoteSearchResults query="match" />
    </MemoryRouter>,
  );
}

describe('NoteSearchResults (F-07)', () => {
  beforeEach(() => vi.clearAllMocks());

  test('AC-27: shows every kind with its label and tags', async () => {
    api.searchNotes.mockResolvedValue({ notes: [hit(1), hit(2, { kind: 'bookmark', tags: [] })], hasMore: false, nextCursor: null });
    show();
    expect(await screen.findByText('Note 1')).toBeTruthy();
    const list = within(screen.getByRole('list', { name: 'Note results' }));
    expect(list.getByText(/Idea · #rust/)).toBeTruthy();
    expect(list.getByText(/^Bookmark ·/)).toBeTruthy();
    expect(api.searchNotes).toHaveBeenCalledWith('match', {});
  });

  test('AC-28: a kind filter re-runs the search with that kind', async () => {
    api.searchNotes.mockResolvedValue({ notes: [hit(1)], hasMore: false, nextCursor: null });
    show();
    await screen.findByText('Note 1');
    fireEvent.change(screen.getByLabelText('Filter by kind'), { target: { value: 'idea' } });
    await waitFor(() => expect(api.searchNotes).toHaveBeenLastCalledWith('match', { kind: 'idea' }));
  });

  test('AC-29: Load more asks for the next page by cursor and appends it', async () => {
    api.searchNotes
      .mockResolvedValueOnce({ notes: [hit(1)], hasMore: true, nextCursor: '0.5_1' })
      .mockResolvedValueOnce({ notes: [hit(2)], hasMore: false, nextCursor: null });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Note 2')).toBeTruthy();
    expect(screen.getByText('Note 1')).toBeTruthy();
    expect(api.searchNotes).toHaveBeenLastCalledWith('match', { cursor: '0.5_1' });
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  test('shows an error line when the search fails', async () => {
    api.searchNotes.mockRejectedValue(new Error('boom'));
    show();
    expect(await screen.findByText('Search failed. Try again.')).toBeTruthy();
  });
});
