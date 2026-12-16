export interface Notification {
  id: number;
  user_id: number;
  type: string;
  title: string;
  body: string;
  target_url: string;
  is_read: boolean;
  created_at: string;
}

export interface NotificationPreference {
  event_type: string;
  enabled: boolean;
}

export interface NotificationsResponse {
  notifications: Notification[];
  has_more: boolean;
  next_cursor?: string;
}

export interface UnreadCountResponse {
  unread_count: number;
}

export interface MarkAllReadResponse {
  marked: number;
}

export interface PreferencesResponse {
  preferences: NotificationPreference[];
}
