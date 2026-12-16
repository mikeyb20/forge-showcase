import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    del: vi.fn(),
    getBaseUrl: vi.fn(() => ''),
  },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import {
  gameBuildLine,
  gameDataName,
  gameForProject,
  gameRepoName,
  gamesApi,
  parseGameSavesMessage,
  isOlderBuild,
  isOtherBuild,
  parseGame,
  parseGameBuilds,
  parseGameList,
  parseGameManifest,
  pendingGameRequests,
} from './games.ts';

const manifest = {
  slug: 'arcane_bastion',
  title: 'Arcane Bastion',
  repo: 'mikeyb20/arcane_bastion',
  commit: 'ABC1234DEF',
  built_at: '2026-12-13T20:00:00Z',
  size_bytes: 43_000_000,
  save_version: 3,
  live: true,
};

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.post.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseGameManifest', () => {
  test('maps the manifest and lower-cases the commit', () => {
    expect(parseGameManifest(manifest)).toEqual({
      slug: 'arcane_bastion',
      title: 'Arcane Bastion',
      repo: 'mikeyb20/arcane_bastion',
      commit: 'abc1234def',
      builtAt: '2026-12-13T20:00:00Z',
      sizeBytes: 43_000_000,
      saveVersion: '3',
      live: true,
    });
  });

  test('refuses a slug or commit that could break a URL', () => {
    expect(parseGameManifest({ ...manifest, slug: '../etc' })).toBeNull();
    expect(parseGameManifest({ ...manifest, slug: 'a/b' })).toBeNull();
    expect(parseGameManifest({ ...manifest, commit: 'abc12/../x' })).toBeNull();
    expect(parseGameManifest({ ...manifest, commit: 'abc' })).toBeNull();
    expect(parseGameManifest(null)).toBeNull();
    expect(parseGameManifest('x')).toBeNull();
  });

  test('missing optional fields become null', () => {
    const m = parseGameManifest({ slug: 'x', commit: 'abcdef0' });
    expect(m).toEqual({
      slug: 'x', title: 'x', repo: null, commit: 'abcdef0', builtAt: null, sizeBytes: null,
      saveVersion: null, live: false,
    });
  });
});

describe('parseGameList', () => {
  test('reads {games} and a bare array, dropping bad entries', () => {
    const g = { slug: 'arcane_bastion', title: 'Arcane Bastion', repo: 'mikeyb20/arcane_bastion', live: manifest, waiting: null };
    expect(parseGameList({ games: [g, { slug: 'no repo' }], next_cursor: null })).toHaveLength(1);
    expect(parseGameList([g])[0]?.live?.commit).toBe('abc1234def');
  });

  test('a game with no live build yet keeps live null', () => {
    expect(parseGame({ slug: 'x', repo: 'o/x', live: null, waiting: null })?.live).toBeNull();
  });

  test('throws on something that is not a list', () => {
    expect(() => parseGameList({ nope: 1 })).toThrow();
  });
});

describe('parseGameBuilds', () => {
  test('maps builds, last build and requests; pending = not done', () => {
    const b = parseGameBuilds({
      live: manifest,
      waiting: null,
      builds: [manifest, { ...manifest, commit: 'bbbbbbb', live: false }, { junk: true }],
      last_build: { at: '2026-12-13T20:00:00Z', commit: 'abc1234', ok: false, step: 'check', log_tail: 'boom' },
      requests: [
        { id: 'r1', action: 'rebuild', commit: null, at: '2026-12-13T21:00:00Z', done_at: null, ok: null, message: null },
        { id: 'r0', action: 'rollback', commit: null, at: '2026-12-13T19:00:00Z', done_at: '2026-12-13T19:01:00Z', ok: true, message: 'done' },
      ],
      next_cursor: null,
    });
    expect(b.builds.map((m) => m.commit)).toEqual(['abc1234def', 'bbbbbbb']);
    expect(b.lastBuild).toEqual({ at: '2026-12-13T20:00:00Z', commit: 'abc1234', ok: false, step: 'check', logTail: 'boom' });
    expect(pendingGameRequests(b).map((r) => r.id)).toEqual(['r1']);
    expect(b.nextCursor).toBeNull();
  });
});

describe('helpers', () => {
  test('repo names match a project GitHub URL', () => {
    expect(gameRepoName('https://github.com/mikeyb20/Arcane_Bastion.git/')).toBe('arcane_bastion');
    expect(gameRepoName('mikeyb20/arcane_bastion')).toBe('arcane_bastion');
    expect(gameRepoName('')).toBeNull();
    const games = parseGameList([{ slug: 'arcane_bastion', repo: 'mikeyb20/arcane_bastion', live: manifest, waiting: null }]);
    expect(gameForProject(games, 'https://github.com/mikeyb20/arcane_bastion')?.slug).toBe('arcane_bastion');
    expect(gameForProject(games, 'https://github.com/mikeyb20/arcane_industry')).toBeNull();
    expect(gameForProject(games, null)).toBeNull();
  });

  test('save names are per user and game, with dashes only', () => {
    expect(gameDataName(12, 'arcane_bastion')).toBe('forge-12-arcane-bastion');
  });

  test('build line and build order', () => {
    const m = parseGameManifest(manifest)!;
    expect(gameBuildLine(m)).toMatch(/^Build abc1234, 13 Dec 2026, 41(\.\d)? MB$/);
    expect(gameBuildLine({ ...m, builtAt: null, sizeBytes: null })).toBe('Build abc1234');
    const older = { ...m, commit: 'bbbbbbb', builtAt: '2026-12-01T00:00:00Z' };
    expect(isOlderBuild(older, m)).toBe(true);
    expect(isOlderBuild(m, older)).toBe(false);
    expect(isOlderBuild({ builtAt: null }, m)).toBe(false);
    expect(isOtherBuild(m, older)).toBe(true);
    expect(isOtherBuild(m, m)).toBe(false);
    expect(isOtherBuild(null, m)).toBe(false);
  });
});

describe('gamesApi', () => {
  test('list, ticket and admin calls hit the contract URLs', async () => {
    mockClient.get.mockResolvedValueOnce({ games: [], next_cursor: null });
    await gamesApi.list();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/games');

    mockClient.post.mockResolvedValueOnce({ url: 'https://h:8443/games/arcane_bastion/start?ticket=ab', origin: 'https://h:8443' });
    expect(await gamesApi.ticket('arcane_bastion', { commit: 'abc1234', builtAt: null, dataName: 'forge-7-arcane-bastion' }))
      .toEqual({ url: 'https://h:8443/games/arcane_bastion/start?ticket=ab', origin: 'https://h:8443' });
    expect(mockClient.post.mock.calls[0]![1]).toEqual({ commit: 'abc1234', data: 'forge-7-arcane-bastion', built_at: '' });
    await gamesApi.rebuild('arcane_bastion');
    await gamesApi.makeLive('arcane_bastion', 'abc1234');
    await gamesApi.rollback('arcane_bastion');
    expect(mockClient.post.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/games/arcane_bastion/ticket',
      '/api/v1/games/arcane_bastion/rebuild',
      '/api/v1/games/arcane_bastion/builds/abc1234/make-live',
      '/api/v1/games/arcane_bastion/rollback',
    ]);

    mockClient.get.mockResolvedValueOnce({ live: null, waiting: null, builds: [], last_build: null, requests: [], next_cursor: null });
    const b = await gamesApi.builds('arcane_bastion');
    expect(b.lastBuild).toBeNull();
  });

  test('refuses a bad slug or commit before any request', async () => {
    await expect(gamesApi.ticket('../x', { commit: 'abc1234', builtAt: null, dataName: 'x' })).rejects.toThrow();
    await expect(gamesApi.ticket('x', { commit: 'zzz', builtAt: null, dataName: 'x' })).rejects.toThrow();
    await expect(gamesApi.makeLive('x', 'zzz')).rejects.toThrow();
    expect(mockClient.post).not.toHaveBeenCalled();
  });

  test('manifest comes from the API', async () => {
    mockClient.get.mockResolvedValueOnce(manifest);
    const m = await gamesApi.manifest('arcane_bastion');
    expect(m.commit).toBe('abc1234def');
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/games/arcane_bastion/manifest');
  });

  test('a ticket link elsewhere than /games/ is refused', async () => {
    mockClient.post.mockResolvedValueOnce({ url: 'https://evil.example/x', origin: null });
    await expect(gamesApi.ticket('arcane_bastion', { commit: 'abc1234', builtAt: null, dataName: 'x' })).rejects.toThrow();
  });

  test('saves messages are read defensively', () => {
    expect(parseGameSavesMessage({ type: 'forge-game-saves', backedUpAs: 'aaaaaaa', restored: true, error: null }))
      .toEqual({ backedUpAs: 'aaaaaaa', restored: true, error: null });
    expect(parseGameSavesMessage({ type: 'other' })).toBeNull();
    expect(parseGameSavesMessage('x')).toBeNull();
  });
});
