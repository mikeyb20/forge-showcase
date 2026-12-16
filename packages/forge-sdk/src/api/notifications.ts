import { getApiClient } from '../configure.ts';
import type {
  NotificationsResponse,
  UnreadCountResponse,
  MarkAllReadResponse,
  PreferencesResponse,
  NotificationPreference,
} from '../types/notification.ts';

export const notificationsApi = {
  list(limit = 20, cursor?: string, unreadOnly = false): Promise<NotificationsResponse> {
    let path = `/api/v1/notifications?limit=${limit}`;
    if (cursor) path += `&cursor=${cursor}`;
    if (unreadOnly) path += `&unread_only=true`;
    return getApiClient().get<NotificationsResponse>(path);
  },

  getCount(): Promise<UnreadCountResponse> {
    return getApiClient().get<UnreadCountResponse>('/api/v1/notifications/count');
  },

  markRead(id: number): Promise<void> {
    return getApiClient().put<void>(`/api/v1/notifications/${id}/read`);
  },

  markAllRead(): Promise<MarkAllReadResponse> {
    return getApiClient().put<MarkAllReadResponse>('/api/v1/notifications/read-all');
  },

  getPreferences(): Promise<PreferencesResponse> {
    return getApiClient().get<PreferencesResponse>('/api/v1/notifications/preferences');
  },

  updatePreferences(preferences: NotificationPreference[]): Promise<PreferencesResponse> {
    return getApiClient().put<PreferencesResponse>('/api/v1/notifications/preferences', { preferences });
  },
};

// Labels for the server's notification `event_type` keys (Settings > Notifications on the web,
// the phone's notification settings). The server returns the canonical list from
// GET /notifications/preferences; known keys get a curated label, anything else a tidied key.
const EVENT_TYPE_LABELS: Record<string, string> = {
  chat_message: 'Chat messages',
  file_shared: 'File shares',
  backup_status: 'Backup alerts',
  automation_report: 'Brief ready',
};

export function formatEventTypeLabel(eventType: string): string {
  const known = EVENT_TYPE_LABELS[eventType];
  if (known) return known;
  const s = eventType.replace(/_/g, ' ').trim();
  if (s.length === 0) return eventType;
  return s.charAt(0).toUpperCase() + s.slice(1);
}
