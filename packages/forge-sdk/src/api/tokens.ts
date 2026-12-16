import { getApiClient } from '../configure.ts';
import type {
  ApiToken,
  ApiTokenListParams,
  ApiTokenListResponse,
  ApiTokenScope,
  CreateApiTokenParams,
  CreateApiTokenResponse,
} from '../types/apiToken.ts';
import { API_TOKEN_SCOPES } from '../types/apiToken.ts';

interface RawApiToken {
  id: number;
  name: string;
  token_prefix: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  expires_at?: string | null;
}

interface RawApiTokenList {
  tokens: RawApiToken[];
  has_more: boolean;
  next_cursor?: string;
}

/** Map one server token; unknown scopes (from a newer server) are dropped. */
export function mapApiToken(raw: RawApiToken): ApiToken {
  return {
    id: raw.id,
    name: raw.name,
    tokenPrefix: raw.token_prefix,
    scopes: raw.scopes.filter((s): s is ApiTokenScope =>
      (API_TOKEN_SCOPES as readonly string[]).includes(s)),
    createdAt: raw.created_at,
    lastUsedAt: raw.last_used_at ?? null,
    revokedAt: raw.revoked_at ?? null,
    expiresAt: raw.expires_at ?? null,
  };
}

/**
 * API tokens (F-08). These routes take a normal login only; a token can never
 * list, create or revoke tokens.
 */
export const tokensApi = {
  /** Own tokens, newest first, revoked ones included. No secrets. */
  async list(params: ApiTokenListParams = {}): Promise<ApiTokenListResponse> {
    const q = new URLSearchParams();
    if (params.limit) q.set('limit', String(params.limit));
    if (params.cursor) q.set('cursor', params.cursor);
    const qs = q.toString();
    const data = await getApiClient().get<RawApiTokenList>(`/api/v1/tokens${qs ? `?${qs}` : ''}`);
    return {
      tokens: data.tokens.map(mapApiToken),
      hasMore: data.has_more,
      nextCursor: data.next_cursor ?? null,
    };
  },

  /** Create a token. The secret in the answer is shown once and never again. */
  async create(params: CreateApiTokenParams): Promise<CreateApiTokenResponse> {
    const body: Record<string, unknown> = { name: params.name, scopes: params.scopes };
    if (params.expiresInDays !== undefined) body.expires_in_days = params.expiresInDays;
    const data = await getApiClient().post<{ token: RawApiToken; secret: string }>(
      '/api/v1/tokens', body);
    return { token: mapApiToken(data.token), secret: data.secret };
  },

  /** Revoke a token; it is refused everywhere from then on. */
  async revoke(id: number): Promise<void> {
    await getApiClient().del<void>(`/api/v1/tokens/${id}`);
  },
};
