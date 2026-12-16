export interface ActivityUser {
  id: number;
  username: string;
  display_name: string | null;
  avatar_path: string | null;
}

export interface Activity {
  id: number;
  user_id: number;
  action: string;
  entity_type: string;
  entity_id: number | null;
  metadata: Record<string, unknown>;
  created_at: string;
  user?: ActivityUser;
}

export interface ActivityFeedResponse {
  activities: Activity[];
  has_more: boolean;
  next_cursor?: { created_at: string; id: number };
}
