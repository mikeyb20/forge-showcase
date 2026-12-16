import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { mapApiToken, tokensApi } from './tokens.ts';
import { API_TOKEN_NAME_MAX, API_TOKEN_SCOPES } from '../types/apiToken.ts';

const raw = {
  id: 7,
  name: 'claude',
  token_prefix: 'forge_pat_abcdef',
  scopes: ['notes:read', 'inbox:write'],
  created_at: '2026-12-08T10:00:00.000Z',
  last_used_at: null,
  revoked_at: null,
};

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.post.mockReset();
  mockClient.del.mockReset();
});

describe('tokensApi', () => {
  test('lists own tokens with the cursor, no secret', async () => {
    mockClient.get.mockResolvedValue({ tokens: [raw], has_more: true, next_cursor: '7' });
    const res = await tokensApi.list();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/tokens');
    expect(res).toEqual({
      tokens: [{
        id: 7, name: 'claude', tokenPrefix: 'forge_pat_abcdef', scopes: ['notes:read', 'inbox:write'],
        createdAt: '2026-12-08T10:00:00.000Z', lastUsedAt: null, revokedAt: null, expiresAt: null,
      }],
      hasMore: true,
      nextCursor: '7',
    });
    expect(JSON.stringify(res)).not.toContain('secret');
  });

  test('forwards limit and cursor; last page has no cursor', async () => {
    mockClient.get.mockResolvedValue({ tokens: [], has_more: false });
    const res = await tokensApi.list({ limit: 10, cursor: '7' });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/tokens?limit=10&cursor=7');
    expect(res.nextCursor).toBeNull();
  });

  test('create posts name and scopes and returns the secret once', async () => {
    mockClient.post.mockResolvedValue({ token: raw, secret: 'forge_pat_abcdefXYZ' });
    const res = await tokensApi.create({ name: 'claude', scopes: ['notes:read', 'inbox:write'] });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/tokens', {
      name: 'claude', scopes: ['notes:read', 'inbox:write'],
    });
    expect(res.secret).toBe('forge_pat_abcdefXYZ');
    expect(res.token.tokenPrefix).toBe('forge_pat_abcdef');
  });

  test('create sends expires_in_days when given and maps expires_at (audit A-22)', async () => {
    mockClient.post.mockResolvedValue({
      token: { ...raw, expires_at: '2027-01-08T10:00:00.000Z' }, secret: 'forge_pat_abcdefXYZ',
    });
    const res = await tokensApi.create({ name: 'claude', scopes: ['notes:read'], expiresInDays: 30 });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/tokens', {
      name: 'claude', scopes: ['notes:read'], expires_in_days: 30,
    });
    expect(res.token.expiresAt).toBe('2027-01-08T10:00:00.000Z');
  });

  test('revoke deletes by id', async () => {
    mockClient.del.mockResolvedValue(undefined);
    await tokensApi.revoke(7);
    expect(mockClient.del).toHaveBeenCalledWith('/api/v1/tokens/7');
  });

  test('maps revoked and used tokens; drops unknown scopes', () => {
    const t = mapApiToken({
      ...raw, scopes: ['notes:read', 'files:write'],
      last_used_at: '2026-12-08T11:00:00.000Z', revoked_at: '2026-12-08T12:00:00.000Z',
    });
    expect(t.scopes).toEqual(['notes:read']);
    expect(t.lastUsedAt).toBe('2026-12-08T11:00:00.000Z');
    expect(t.revokedAt).toBe('2026-12-08T12:00:00.000Z');
  });

  test('scope list and name limit match the server', () => {
    expect(API_TOKEN_SCOPES).toEqual(['notes:read', 'inbox:write']);
    expect(API_TOKEN_NAME_MAX).toBe(58);
  });
});
