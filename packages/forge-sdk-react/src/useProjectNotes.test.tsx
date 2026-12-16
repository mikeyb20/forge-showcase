import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Note } from '@forge/sdk';

const { list } = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return { ...actual, notesApi: { list } };
});
const { useProjectNotes } = await import('./useProjectNotes.ts');

const note = (id: number) => ({ id, title: `N${id}` }) as unknown as Note;

beforeEach(() => list.mockReset());

describe('useProjectNotes (AC-16)', () => {
  test('lists the project notes and pages with the cursor', async () => {
    list
      .mockResolvedValueOnce({ notes: [note(2)], hasMore: true, nextCursor: 'c' })
      .mockResolvedValueOnce({ notes: [note(1)], hasMore: false, nextCursor: null });
    const { result } = renderHook(() => useProjectNotes(9, true));
    await waitFor(() => expect(result.current.notes).toHaveLength(1));
    expect(list).toHaveBeenCalledWith({ projectId: 9, limit: 20 });
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.notes.map((n) => n.id)).toEqual([2, 1]));
    expect(list).toHaveBeenLastCalledWith({ projectId: 9, limit: 20, cursor: 'c' });
    expect(result.current.hasMore).toBe(false);
  });

  test('asks nothing when not the owner, and reports a failed load', async () => {
    const off = renderHook(() => useProjectNotes(9, false));
    expect(off.result.current.loading).toBe(false);
    expect(list).not.toHaveBeenCalled();
    list.mockRejectedValueOnce(new Error('down'));
    const { result } = renderHook(() => useProjectNotes(9, true));
    await waitFor(() => expect(result.current.error).toBe('down'));
  });
});
