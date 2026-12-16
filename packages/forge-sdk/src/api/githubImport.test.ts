import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { githubImportApi, mapGithubRepoCandidate } from './githubImport.ts';

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.post.mockReset();
});

describe('githubImportApi.lookup (AC-79, AC-80)', () => {
  test('asks for the one typed name and maps the preview', async () => {
    mockClient.get.mockResolvedValue({
      full_name: 'mikeyb20/forge', name: 'forge', description: 'Custom HTTP server', private: true,
      pushed_at: '2026-12-07T21:15:00Z', html_url: 'https://github.com/mikeyb20/forge',
      already_imported: false,
    });
    const r = await githubImportApi.lookup('  mikeyb20/forge ');
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/admin/github/repo?name=mikeyb20%2Fforge');
    expect(r).toEqual({
      fullName: 'mikeyb20/forge', name: 'forge', description: 'Custom HTTP server', isPrivate: true,
      pushedAt: '2026-12-07T21:15:00Z', htmlUrl: 'https://github.com/mikeyb20/forge',
      alreadyImported: false,
    });
  });

  test('null description and push, already imported (AC-82)', () => {
    expect(mapGithubRepoCandidate({
      full_name: 'a/b', name: 'b', description: null, private: false, pushed_at: null,
      html_url: 'https://github.com/a/b', already_imported: true,
    })).toMatchObject({ description: null, pushedAt: null, isPrivate: false, alreadyImported: true });
  });
});

describe('githubImportApi.add (AC-80, AC-81)', () => {
  test('posts the full name once', async () => {
    mockClient.post.mockResolvedValue({ id: 7, title: 'forge', is_public: false, is_featured: false });
    const p = await githubImportApi.add('mikeyb20/forge');
    expect(mockClient.post).toHaveBeenCalledTimes(1);
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/admin/github/repo/import', {
      full_name: 'mikeyb20/forge',
    });
    expect(p.id).toBe(7);
  });
});
