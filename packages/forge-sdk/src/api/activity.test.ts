import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({ mockClient: { get: vi.fn() } }));
vi.mock('../configure.ts', () => ({ getApiClient: () => mockClient }));

import { activityApi } from './activity.ts';

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.get.mockResolvedValue({ activities: [], has_more: false });
});

describe('activityApi ranges (AC-109)', () => {
  test('global feed sends from/to with type and cursor', async () => {
    await activityApi.getGlobalActivity(
      { cursor_created_at: '2026-12-01T00:00:00Z', cursor_id: 9 },
      'user.login',
      { from: '2026-11-08T00:00:00.000Z', to: '2026-12-08T00:00:00.000Z' },
    );
    const url = new URL('http://x' + mockClient.get.mock.calls[0]![0]);
    expect(url.pathname).toBe('/api/v1/activity');
    expect(url.searchParams.get('from')).toBe('2026-11-08T00:00:00.000Z');
    expect(url.searchParams.get('to')).toBe('2026-12-08T00:00:00.000Z');
    expect(url.searchParams.get('type')).toBe('user.login');
    expect(url.searchParams.get('cursor_id')).toBe('9');
  });

  test('user feed sends from only; All sends no bounds', async () => {
    await activityApi.getUserActivity(4, undefined, undefined, { from: '2026-12-08T05:00:00.000Z' });
    expect(mockClient.get.mock.calls[0]![0]).toBe('/api/v1/users/4/activity?from=2026-12-08T05%3A00%3A00.000Z');
    await activityApi.getUserActivity(4);
    expect(mockClient.get.mock.calls[1]![0]).toBe('/api/v1/users/4/activity');
  });
});
