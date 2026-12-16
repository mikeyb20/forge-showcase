import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));
vi.mock('../configure.ts', () => ({ getApiClient: () => mockClient }));

import { loadReportNeighbours } from './reports.ts';

function raw(id: number) {
  return {
    id, owner_id: 1, title: `R${id}`, body_md: '', kind: 'report', state: 'filed',
    source: 'automation:brief', created_at: '2026-12-01T05:00:00Z', updated_at: '2026-12-01T05:00:00Z',
  };
}

beforeEach(() => mockClient.get.mockReset());

describe('loadReportNeighbours (AC-56)', () => {
  test('one page is enough when the older neighbour is on it', async () => {
    mockClient.get.mockResolvedValueOnce({ notes: [raw(5), raw(4), raw(3)], has_more: true, next_cursor: 'c' });
    const n = await loadReportNeighbours(4);
    expect(mockClient.get).toHaveBeenCalledTimes(1);
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/notes?limit=100&kind=report');
    expect(n.newer?.id).toBe(5);
    expect(n.older?.id).toBe(3);
  });

  test('pages on when the report is last on a page', async () => {
    mockClient.get
      .mockResolvedValueOnce({ notes: [raw(5), raw(4)], has_more: true, next_cursor: 'c1' })
      .mockResolvedValueOnce({ notes: [raw(3)], has_more: false });
    const n = await loadReportNeighbours(4);
    expect(mockClient.get).toHaveBeenCalledTimes(2);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/notes?limit=100&cursor=c1&kind=report');
    expect(n.older?.id).toBe(3);
  });

  test('the oldest report has no Previous', async () => {
    mockClient.get.mockResolvedValueOnce({ notes: [raw(5), raw(4)], has_more: false });
    const n = await loadReportNeighbours(4);
    expect(n).toEqual({ newer: expect.objectContaining({ id: 5 }), older: null });
  });
});
