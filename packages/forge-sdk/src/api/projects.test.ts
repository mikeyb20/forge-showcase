import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { PROJECT_ACTIVITY_RETRIES, projectsApi } from './projects.ts';
import { pendingRetryTiming } from './pending.ts';
import { ServiceUnavailableError } from '../errors.ts';

const activity = {
  repo: 'mikeyb20/forge',
  commits: [{ sha: 'a', message: 'Fix', date: null, author: null, url: 'https://github.com/mikeyb20/forge/commit/a' }],
  commits_error: null,
  commits_stale: false,
  note: null,
  note_error: null,
};

describe('item 42: project activity', () => {
  beforeEach(() => {
    mockClient.get.mockReset();
    vi.spyOn(pendingRetryTiming, 'sleep').mockImplementation(async () => undefined);
  });

  test('asks its endpoint and waits out pending answers', async () => {
    mockClient.get
      .mockResolvedValueOnce({ pending: true, state: 'fetching' })
      .mockResolvedValueOnce(activity);
    await expect(projectsApi.getActivity(7)).resolves.toEqual(activity);
    expect(mockClient.get).toHaveBeenCalledTimes(2);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/projects/7/activity');
  });

  test('gives up after its retries', async () => {
    mockClient.get.mockResolvedValue({ pending: true });
    await expect(projectsApi.getActivity(7)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(mockClient.get).toHaveBeenCalledTimes(PROJECT_ACTIVITY_RETRIES + 1);
  });
});

describe('fix list 32: README and repo stats wait out the server worker', () => {
  beforeEach(() => {
    mockClient.get.mockReset();
    vi.spyOn(pendingRetryTiming, 'sleep').mockImplementation(async () => undefined);
  });

  test('README: pending, then the copy; onPending sees the wait', async () => {
    const onPending = vi.fn();
    mockClient.get
      .mockResolvedValueOnce({ pending: true, state: 'fetching' })
      .mockResolvedValueOnce({ markdown: '# Forge', cached: false, stale: false });
    await expect(projectsApi.getReadme(3, onPending)).resolves.toEqual({ markdown: '# Forge', cached: false, stale: false });
    expect(onPending).toHaveBeenCalledWith({ pending: true, state: 'fetching' });
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/projects/3/readme');
  });

  test('stats: pending, then the copy', async () => {
    mockClient.get
      .mockResolvedValueOnce({ pending: true })
      .mockResolvedValueOnce({ stars: 2, language: 'C++', description: '', cached: true, stale: true });
    const s = await projectsApi.getRepoStats(3);
    expect(s.stale).toBe(true);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/projects/3/github-stats');
  });

  test('gives up after the same retries as activity', async () => {
    mockClient.get.mockResolvedValue({ pending: true });
    await expect(projectsApi.getReadme(3)).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(mockClient.get).toHaveBeenCalledTimes(PROJECT_ACTIVITY_RETRIES + 1);
  });
});
