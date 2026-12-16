import type { ActivityFeedResponse } from '../types/activity.ts';
import { getApiClient } from '../configure.ts';

interface CursorParams {
  cursor_created_at?: string;
  cursor_id?: number;
}

/** Date range for the feed (F-25): ISO timestamps; `from` inclusive, `to` exclusive. */
export interface ActivityRangeParams {
  from?: string;
  to?: string;
}

function buildQuery(cursor?: CursorParams, type?: string, range?: ActivityRangeParams): string {
  const params = new URLSearchParams();
  if (cursor?.cursor_created_at) params.set('cursor_created_at', cursor.cursor_created_at);
  if (cursor?.cursor_id) params.set('cursor_id', String(cursor.cursor_id));
  if (type) params.set('type', type);
  if (range?.from) params.set('from', range.from);
  if (range?.to) params.set('to', range.to);
  const qs = params.toString();
  return qs ? '?' + qs : '';
}

export const activityApi = {
  async getUserActivity(
    userId: number,
    cursor?: CursorParams,
    type?: string,
    range?: ActivityRangeParams,
  ): Promise<ActivityFeedResponse> {
    return getApiClient().get<ActivityFeedResponse>(
      `/api/v1/users/${userId}/activity${buildQuery(cursor, type, range)}`,
    );
  },

  async getGlobalActivity(
    cursor?: CursorParams,
    type?: string,
    range?: ActivityRangeParams,
  ): Promise<ActivityFeedResponse> {
    return getApiClient().get<ActivityFeedResponse>(
      `/api/v1/activity${buildQuery(cursor, type, range)}`,
    );
  },
};
