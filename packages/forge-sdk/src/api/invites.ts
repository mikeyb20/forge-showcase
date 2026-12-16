import type {
  Invite,
  CreateInviteRequest,
  CreateInviteResponse,
} from '../types/invite.ts';
import { getApiClient } from '../configure.ts';

interface RawInvite {
  id: number;
  code: string;
  created_by: number;
  created_by_name: string | null;
  used_by: number | null;
  used_by_name: string | null;
  created_at: string;
  expires_at: string | null;
}

interface RawCreateInviteResponse {
  id: number;
  code: string;
  created_at: string;
  expires_at: string | null;
}

interface RawListResponse {
  items: RawInvite[];
  has_more: boolean;
  next_cursor?: { created_at: string; id: number };
}

export interface ListInvitesResult {
  items: Invite[];
  hasMore: boolean;
  nextCursor?: { createdAt: string; id: number };
}

function mapInvite(raw: RawInvite): Invite {
  return {
    id: raw.id,
    code: raw.code,
    createdBy: raw.created_by,
    createdByName: raw.created_by_name,
    usedBy: raw.used_by,
    usedByName: raw.used_by_name,
    createdAt: raw.created_at,
    expiresAt: raw.expires_at,
  };
}

export const invitesApi = {
  async create(req?: CreateInviteRequest): Promise<CreateInviteResponse> {
    const body: Record<string, unknown> = {};
    if (req?.expiresInHours !== undefined) body.expires_in_hours = req.expiresInHours;
    const raw = await getApiClient().post<RawCreateInviteResponse>('/api/v1/invites', body);
    return {
      id: raw.id,
      code: raw.code,
      createdAt: raw.created_at,
      expiresAt: raw.expires_at,
    };
  },

  async list(
    cursor?: { createdAt: string; id: number },
    limit = 20,
  ): Promise<ListInvitesResult> {
    const params = new URLSearchParams();
    params.set('limit', String(limit));
    if (cursor) {
      params.set('cursor_created_at', cursor.createdAt);
      params.set('cursor_id', String(cursor.id));
    }
    const raw = await getApiClient().get<RawListResponse>(
      '/api/v1/invites?' + params.toString(),
    );
    const result: ListInvitesResult = {
      items: raw.items.map(mapInvite),
      hasMore: raw.has_more,
    };
    if (raw.next_cursor) {
      result.nextCursor = { createdAt: raw.next_cursor.created_at, id: raw.next_cursor.id };
    }
    return result;
  },

  async remove(id: number): Promise<void> {
    await getApiClient().del<void>('/api/v1/invites/' + id);
  },
};
