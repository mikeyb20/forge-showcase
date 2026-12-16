import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { tagsApi } from './tags.ts';

beforeEach(() => {
  mockClient.get.mockReset();
});

describe('tagsApi.list', () => {
  test('AC-14: returns names with use counts and the cursor', async () => {
    mockClient.get.mockResolvedValue({
      tags: [{ id: 3, name: 'Rust', count: 2 }], has_more: true, next_cursor: '3',
    });
    const res = await tagsApi.list();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/tags');
    expect(res).toEqual({ tags: [{ id: 3, name: 'Rust', count: 2 }], hasMore: true, nextCursor: '3' });
  });

  test('AC-14: forwards limit and cursor; last page has no cursor', async () => {
    mockClient.get.mockResolvedValue({ tags: [], has_more: false });
    const res = await tagsApi.list({ limit: 20, cursor: '9' });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/tags?limit=20&cursor=9');
    expect(res.nextCursor).toBeNull();
  });

  test('names() pages through every tag', async () => {
    mockClient.get
      .mockResolvedValueOnce({ tags: [{ id: 1, name: 'a', count: 1 }], has_more: true, next_cursor: '1' })
      .mockResolvedValueOnce({ tags: [{ id: 2, name: 'b', count: 1 }], has_more: false });
    expect(await tagsApi.names()).toEqual(['a', 'b']);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/tags?limit=100&cursor=1');
  });
});
