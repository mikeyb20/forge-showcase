import { getApiClient } from '../configure.ts';
import type { EventRemindersResponse, SetRemindersRequest } from '../types/reminder.ts';

export const remindersApi = {
  async get(eventId: number): Promise<EventRemindersResponse> {
    return getApiClient().get<EventRemindersResponse>(`/api/v1/events/${eventId}/reminders`);
  },

  async set(eventId: number, req: SetRemindersRequest): Promise<EventRemindersResponse> {
    return getApiClient().put<EventRemindersResponse>(`/api/v1/events/${eventId}/reminders`, req);
  },
};
