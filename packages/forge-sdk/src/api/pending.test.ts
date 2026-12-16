import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { PENDING_RETRIES, pendingRetryTiming, retryWhilePending } from './pending.ts';
import { dashboardApi } from './dashboard.ts';
import { githubImportApi } from './githubImport.ts';
import { todosApi } from './todos.ts';
import { ServiceUnavailableError } from '../errors.ts';

const waits: number[] = [];
beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.post.mockReset();
  waits.length = 0;
  vi.spyOn(pendingRetryTiming, 'sleep').mockImplementation(async (ms: number) => { waits.push(ms); });
});

describe('retryWhilePending', () => {
  test('passes each pending answer to onPending and returns the first real one', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ pending: true, state: 'fetching', retry_after_ms: 500 })
      .mockResolvedValueOnce({ ok: 1 });
    const seen: string[] = [];
    await expect(retryWhilePending(request, 3, (p) => seen.push(p.state ?? ''))).resolves.toEqual({ ok: 1 });
    expect(seen).toEqual(['fetching']);
    expect(waits).toEqual([500]);
  });

  test(`gives up after ${PENDING_RETRIES} re-asks by default`, async () => {
    const request = vi.fn().mockResolvedValue({ pending: true });
    await expect(retryWhilePending(request)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(request).toHaveBeenCalledTimes(PENDING_RETRIES + 1);
  });

  test('an answer with pending: false is a real answer', async () => {
    const request = vi.fn().mockResolvedValue({ pending: false, x: 1 });
    await expect(retryWhilePending(request)).resolves.toEqual({ pending: false, x: 1 });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('item 26: adding an RSS feed waits for the server to check it', () => {
  test('re-sends the same POST while pending, then returns the feed', async () => {
    const feed = { id: 3, url: 'https://e.com/f', title: 'F', items: [] };
    mockClient.post
      .mockResolvedValueOnce({ pending: true, state: 'fetching', retry_after_ms: 1000 })
      .mockResolvedValueOnce({ pending: true, state: 'fetching', retry_after_ms: 1000 })
      .mockResolvedValueOnce(feed);
    await expect(dashboardApi.addRSSFeed('https://e.com/f')).resolves.toEqual(feed);
    expect(mockClient.post).toHaveBeenCalledTimes(3);
    for (const call of mockClient.post.mock.calls) {
      expect(call).toEqual(['/api/v1/dashboard/rss', { url: 'https://e.com/f' }]);
    }
  });

  test('allows a slow feed more than the default budget', async () => {
    mockClient.post.mockResolvedValue({ pending: true });
    await expect(dashboardApi.addRSSFeed('https://e.com/f')).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(mockClient.post.mock.calls.length).toBeGreaterThan(PENDING_RETRIES + 1);
  });

  test('reading feeds never retries (the server serves what it has)', async () => {
    mockClient.get.mockResolvedValue({ feeds: [] });
    await expect(dashboardApi.getRSSFeeds()).resolves.toEqual({ feeds: [] });
    expect(mockClient.get).toHaveBeenCalledTimes(1);
  });
});

describe('item 27: to-dos and focus projects retry while GitHub is read', () => {
  test('focus projects: pending, then the list', async () => {
    const data = { projects: [], truncated: false, fetched_at: 'x', stale: false };
    mockClient.get.mockResolvedValueOnce({ pending: true, state: 'fetching' }).mockResolvedValueOnce(data);
    await expect(dashboardApi.getFocusProjects()).resolves.toEqual(data);
    expect(mockClient.get).toHaveBeenCalledTimes(2);
  });

  test('to-do list: pending, then the page', async () => {
    mockClient.get
      .mockResolvedValueOnce({ pending: true, retry_after_ms: 1000 })
      .mockResolvedValueOnce({ items: [], has_more: false, source: 'automation' });
    const page = await todosApi.list();
    expect(page.items).toEqual([]);
    expect(page.source).toBe('automation');
    expect(mockClient.get).toHaveBeenCalledTimes(2);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/todos');
  });
});

describe('item 28: GitHub lookup and add report progress', () => {
  const repo = {
    full_name: 'o/r', name: 'r', description: null, private: true,
    pushed_at: null, html_url: 'https://github.com/o/r', already_imported: false,
  };

  test('lookup: pending with looking_up, then the preview', async () => {
    mockClient.get.mockResolvedValueOnce({ pending: true, state: 'looking_up' }).mockResolvedValueOnce(repo);
    const states: string[] = [];
    const c = await githubImportApi.lookup(' r ', (s) => states.push(s));
    expect(c.fullName).toBe('o/r');
    expect(states).toEqual(['looking_up']);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/admin/github/repo?name=r');
  });

  test('add: pending with fetching, then the project', async () => {
    mockClient.post.mockResolvedValueOnce({ pending: true, state: 'fetching' }).mockResolvedValueOnce({ id: 9 });
    const states: string[] = [];
    await expect(githubImportApi.add('o/r', (s) => states.push(s))).resolves.toEqual({ id: 9 });
    expect(states).toEqual(['fetching']);
    expect(mockClient.post).toHaveBeenCalledTimes(2);
  });

  test('works without a progress callback', async () => {
    mockClient.post.mockResolvedValueOnce({ pending: true }).mockResolvedValueOnce({ id: 9 });
    await expect(githubImportApi.add('o/r')).resolves.toEqual({ id: 9 });
  });
});
