import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { AssistantConversation } from '@forge/sdk';

const api = vi.hoisted(() => ({
  conversations: vi.fn(),
  createConversation: vi.fn(),
  updateConversation: vi.fn(),
  deleteConversation: vi.fn(),
}));
vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return { ...actual, assistantApi: api };
});
const { blankConversation, conversationTitle, useConversations, UNTITLED_CHAT } = await import(
  './useConversations.ts'
);

const chat = (id: number, title = `C${id}`, preview = 'hi'): AssistantConversation => ({
  id,
  title,
  preview,
  createdAt: '2026-12-11T10:00:00Z',
  updatedAt: '2026-12-11T10:00:00Z',
  archived: false,
});

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
});

describe('useConversations (shared by web and phone, fix 79)', () => {
  test('loads the first page, pages with the cursor and keeps ids unique', async () => {
    api.conversations
      .mockResolvedValueOnce({ items: [chat(3), chat(2)], hasMore: true, nextCursor: 'c' })
      .mockResolvedValueOnce({ items: [chat(2), chat(1)], hasMore: false, nextCursor: null });
    const { result } = renderHook(() => useConversations(''));
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(api.conversations).toHaveBeenCalledWith({ q: '', limit: 30 });
    expect(result.current.hasMore).toBe(true);
    await act(() => result.current.loadMore());
    expect(result.current.items.map((c) => c.id)).toEqual([3, 2, 1]);
    expect(api.conversations).toHaveBeenLastCalledWith({ q: '', cursor: 'c', limit: 30 });
    expect(result.current.hasMore).toBe(false);
  });

  test('create puts the chat on top, rename keeps its place, remove drops it', async () => {
    api.conversations.mockResolvedValueOnce({ items: [chat(2), chat(1)], hasMore: false, nextCursor: null });
    api.createConversation.mockResolvedValueOnce(chat(3, '', ''));
    api.updateConversation.mockResolvedValueOnce(chat(1, 'Renamed'));
    api.deleteConversation.mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useConversations(''));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.create();
    });
    expect(result.current.items.map((c) => c.id)).toEqual([3, 2, 1]);
    await act(async () => {
      await result.current.rename(1, 'Renamed');
    });
    expect(result.current.items.map((c) => conversationTitle(c))).toEqual([UNTITLED_CHAT, 'C2', 'Renamed']);
    await act(() => result.current.remove(2));
    expect(result.current.items.map((c) => c.id)).toEqual([3, 1]);
  });

  test('says when the assistant is off (no conversation routes)', async () => {
    const { NotFoundError } = await import('@forge/sdk');
    api.conversations.mockRejectedValueOnce(new NotFoundError('nope'));
    const { result } = renderHook(() => useConversations(''));
    await waitFor(() => expect(result.current.error).toBe('The assistant is turned off on this server.'));
  });

  test('blankConversation finds an empty untitled chat to reuse', () => {
    expect(blankConversation([chat(1), chat(2, '', '')])?.id).toBe(2);
    expect(blankConversation([chat(1), chat(2, '', 'said hi')])).toBeUndefined();
  });
});
