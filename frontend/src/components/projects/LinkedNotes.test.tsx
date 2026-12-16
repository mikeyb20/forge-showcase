import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Note } from '@forge/sdk';
import { LinkedNotes } from './LinkedNotes.tsx';

const { list } = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  notesApi: { list },
}));

function note(id: number, over: Partial<Note> = {}): Note {
  return {
    id, ownerId: 1, title: `Linked ${id}`, bodyMd: '', kind: 'idea', state: 'filed', url: null,
    source: null, projectId: 4, tags: [], createdAt: '2026-12-07T15:00:00Z', updatedAt: '2026-12-07T15:00:00Z',
    ...over,
  };
}

beforeEach(() => list.mockReset());

describe('LinkedNotes (AC-16)', () => {
  test('lists the project notes, links each one, and pages', async () => {
    list
      .mockResolvedValueOnce({ notes: [note(2)], hasMore: true, nextCursor: 'c' })
      .mockResolvedValueOnce({ notes: [note(1)], hasMore: false, nextCursor: null });
    render(<MemoryRouter><LinkedNotes projectId={4} /></MemoryRouter>);
    const first = await screen.findByRole('link', { name: /Linked 2/ });
    expect(first.getAttribute('href')).toBe('/notes/2?project=4');
    expect(list).toHaveBeenCalledWith({ projectId: 4, limit: 20 });
    expect(screen.getByRole('link', { name: 'Open in Notes' }).getAttribute('href')).toBe('/notes?project=4');
    fireEvent.click(screen.getByText('Load more'));
    expect(await screen.findByRole('link', { name: /Linked 1/ })).toBeTruthy();
  });

  test('says when nothing is linked', async () => {
    list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    render(<MemoryRouter><LinkedNotes projectId={4} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('No notes linked to this project yet.')).toBeTruthy());
  });
});
