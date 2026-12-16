import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));
vi.mock('../configure.ts', () => ({ getApiClient: () => mockClient }));

import { searchApi } from './search.ts';

beforeEach(() => mockClient.get.mockReset());

describe('searchApi.searchNotes (M-12)', () => {
  test('AC-28: sends every filter; AC-29: maps the cursor', async () => {
    mockClient.get.mockResolvedValue({ notes: [{ id: 1 }], has_more: true, next_cursor: '0.06_7' });
    const page = await searchApi.searchNotes('tower', {
      kind: 'idea', state: 'inbox', projectId: 3, tags: ['rust', 'c++'], cursor: '0.1_9', limit: 10,
    });
    expect(mockClient.get).toHaveBeenCalledWith(
      '/api/v1/search?q=tower&type=notes&limit=10&kind=idea&state=inbox&project_id=3&tag=rust&tag=c%2B%2B&cursor=0.1_9',
    );
    expect(page).toEqual({ notes: [{ id: 1 }], hasMore: true, nextCursor: '0.06_7' });
  });

  test('archived opt-in, defaults, and a last page', async () => {
    mockClient.get.mockResolvedValue({ notes: [] });
    const page = await searchApi.searchNotes('tower', { includeArchived: true });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/search?q=tower&type=notes&limit=20&include_archived=true');
    expect(page).toEqual({ notes: [], hasMore: false, nextCursor: null });
  });
});
