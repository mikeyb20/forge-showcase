import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { notesApi } from '@forge/sdk';
import type { Note } from '@forge/sdk';
import { QuickNotesWidget } from './QuickNotesWidget.tsx';
import { captureRequest } from '../notes/captureRequest.ts';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  notesApi: { list: vi.fn(), create: vi.fn() },
}));

const mockApi = vi.mocked(notesApi);

function note(id: number, title: string, updatedAt: string, bodyMd = ''): Note {
  return {
    id, ownerId: 1, title, bodyMd, kind: 'note', state: 'filed', url: null, source: null,
    projectId: null, tags: [], createdAt: '2026-01-01T00:00:00Z', updatedAt,
  };
}

function renderWidget() {
  return render(
    <MemoryRouter>
      <QuickNotesWidget />
    </MemoryRouter>,
  );
}

describe('QuickNotesWidget', () => {
  beforeEach(() => vi.clearAllMocks());

  test('shows the five most recently updated, linked, with a plain-text preview', async () => {
    const notes = [1, 2, 3, 4, 5, 6].map((i) => note(i, `Note ${i}`, `2026-12-0${i}T00:00:00Z`));
    notes[5] = note(6, 'Groceries', '2026-12-06T00:00:00Z', '## List\n- **eggs**');
    notes[0] = note(1, 'Oldest edit', '2025-01-01T00:00:00Z');
    mockApi.list.mockResolvedValue({ notes, hasMore: false, nextCursor: null });

    renderWidget();
    const first = await screen.findByText('Groceries');
    expect(mockApi.list).toHaveBeenCalledWith({ limit: 100 });
    expect(first.closest('a')).toHaveAttribute('href', '/notes/6');
    expect(screen.getByText('List eggs')).toBeInTheDocument();
    const titles = screen.getAllByRole('link').map((a) => a.querySelector('p')?.textContent);
    expect(titles).toEqual(['Groceries', 'Note 5', 'Note 4', 'Note 3', 'Note 2']);
  });

  test('empty and error states', async () => {
    mockApi.list.mockResolvedValueOnce({ notes: [], hasMore: false, nextCursor: null });
    const { unmount } = renderWidget();
    expect(await screen.findByText('No notes yet')).toBeInTheDocument();
    unmount();

    mockApi.list.mockRejectedValueOnce(new Error('Network down'));
    renderWidget();
    expect(await screen.findByText('Network down')).toBeInTheDocument();
  });

  test('Enter creates a note titled with the line, then refreshes (AC-25)', async () => {
    mockApi.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    mockApi.create.mockResolvedValue(note(9, 'Call the plumber', '2026-12-05T12:00:00Z'));
    renderWidget();
    await screen.findByText('No notes yet');

    const input = screen.getByPlaceholderText('Quick note…');
    fireEvent.change(input, { target: { value: '  Call the plumber  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(mockApi.create).toHaveBeenCalledWith({ title: 'Call the plumber', state: 'inbox', source: 'web' }));
    await waitFor(() => expect(mockApi.list).toHaveBeenCalledTimes(2));
    expect(input).toHaveValue('');
  });

  test('AC-25 a quick note lands in the inbox exactly as the Inbox capture box sends it', async () => {
    mockApi.list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    mockApi.create.mockResolvedValue(note(10, 'https://example.com/a', '2026-12-05T12:00:00Z'));
    renderWidget();
    await screen.findByText('No notes yet');

    const input = screen.getByPlaceholderText('Quick note…');
    fireEvent.change(input, { target: { value: 'https://example.com/a' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(mockApi.create).toHaveBeenCalledTimes(1));
    const sent = mockApi.create.mock.calls[0][0];
    expect(sent).toEqual(captureRequest('https://example.com/a'));
    expect(sent).toMatchObject({ state: 'inbox', source: 'web', kind: 'bookmark', url: 'https://example.com/a' });
  });
});
