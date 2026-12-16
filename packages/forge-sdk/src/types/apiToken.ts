/** API token scopes, Phase 1 (Forge Hub F-08, 03-technical.md Interfaces). */
export type ApiTokenScope = 'notes:read' | 'inbox:write';

export const API_TOKEN_SCOPES: readonly ApiTokenScope[] = ['notes:read', 'inbox:write'];

/** Longest token name: it becomes the note source `token:{name}` (64 characters). */
export const API_TOKEN_NAME_MAX = 58;

/** One of the caller's API tokens. Never carries the secret. */
export interface ApiToken {
  id: number;
  name: string;
  /** `forge_pat_` plus the first characters of the secret, to tell tokens apart. */
  tokenPrefix: string;
  scopes: ApiTokenScope[];
  createdAt: string;
  lastUsedAt: string | null;
  /** Set once revoked; a revoked token is refused everywhere. */
  revokedAt: string | null;
  /** After this time the token is refused. null = made before tokens expired (no expiry). */
  expiresAt: string | null;
}

/** POST /api/v1/tokens answer: the only place the secret ever appears. */
export interface CreateApiTokenResponse {
  token: ApiToken;
  /** `forge_pat_…`. Shown once; Forge cannot show it again. */
  secret: string;
}

/** Lifetimes the create form offers, in days (the server takes any 1-365). */
export const API_TOKEN_EXPIRY_DAYS: readonly number[] = [7, 30, 90, 365];
export const API_TOKEN_DEFAULT_EXPIRY_DAYS = 90;

export interface CreateApiTokenParams {
  name: string;
  scopes: ApiTokenScope[];
  /** 1-365; the server's default is 90. */
  expiresInDays?: number;
}

export interface ApiTokenListParams {
  /** 1-100, default 50. */
  limit?: number;
  cursor?: string;
}

export interface ApiTokenListResponse {
  tokens: ApiToken[];
  hasMore: boolean;
  nextCursor: string | null;
}
