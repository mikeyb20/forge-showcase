// 'EventRecord' (not 'Event' — DOM clash). This is the events-vertical record (chunk 68).
export interface EventRecord {
  id: number;
  ownerId: number;
  title: string;
  description: string;
  startLocal: string; // naive wall-clock "YYYY-MM-DDTHH:MM:SS"
  endLocal: string;
  timezone: string;
  allDay: boolean;
  rrule: string | null;
  startUtc: string; // ISO-8601-Z
  createdAt: string;
  updatedAt: string;
}

// A virtual occurrence produced by expanding an event's recurrence rule.
export interface EventInstance {
  eventId: number;
  startUtc: string;
  endUtc: string;
  title: string;
  description: string;
  allDay: boolean;
  rrule: string | null;
}

export interface CreateEventRequest {
  title: string;
  description?: string;
  startLocal: string;
  endLocal: string;
  timezone?: string;
  allDay?: boolean;
  rrule?: string | null;
}

export type UpdateEventRequest = Partial<CreateEventRequest>;

export interface EventListParams {
  limit?: number;
  cursor?: string;
}

export interface EventListResponse {
  events: EventRecord[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface EventInstancesParams {
  from: string;
  to: string;
  limit?: number;
}

export interface EventInstancesResponse {
  instances: EventInstance[];
  truncated: boolean;
}
