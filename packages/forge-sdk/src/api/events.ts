import { getApiClient } from '../configure.ts';
import type {
  EventRecord,
  EventInstance,
  CreateEventRequest,
  UpdateEventRequest,
  EventListParams,
  EventListResponse,
  EventInstancesParams,
  EventInstancesResponse,
} from '../types/event.ts';

interface RawEvent {
  id: number;
  owner_id: number;
  title: string;
  description: string;
  start_local: string;
  end_local: string;
  timezone: string;
  all_day: boolean;
  rrule: string | null;
  start_utc: string;
  created_at: string;
  updated_at: string;
}

interface RawInstance {
  event_id: number;
  start_utc: string;
  end_utc: string;
  title: string;
  description: string;
  all_day: boolean;
  rrule: string | null;
}

function mapEvent(r: RawEvent): EventRecord {
  return {
    id: r.id,
    ownerId: r.owner_id,
    title: r.title,
    description: r.description,
    startLocal: r.start_local,
    endLocal: r.end_local,
    timezone: r.timezone,
    allDay: r.all_day,
    rrule: r.rrule,
    startUtc: r.start_utc,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapInstance(r: RawInstance): EventInstance {
  return {
    eventId: r.event_id,
    startUtc: r.start_utc,
    endUtc: r.end_utc,
    title: r.title,
    description: r.description,
    allDay: r.all_day,
    rrule: r.rrule,
  };
}

interface RawEventList {
  events: RawEvent[];
  has_more: boolean;
  next_cursor?: string;
}

interface RawInstanceList {
  instances: RawInstance[];
  truncated: boolean;
}

// Build a snake_case request body, including only fields that are defined.
function buildEventBody(data: CreateEventRequest | UpdateEventRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (data.title !== undefined) body.title = data.title;
  if (data.description !== undefined) body.description = data.description;
  if (data.startLocal !== undefined) body.start_local = data.startLocal;
  if (data.endLocal !== undefined) body.end_local = data.endLocal;
  if (data.timezone !== undefined) body.timezone = data.timezone;
  if (data.allDay !== undefined) body.all_day = data.allDay;
  if (data.rrule !== undefined) body.rrule = data.rrule;
  return body;
}

export const eventsApi = {
  async list(params: EventListParams = {}): Promise<EventListResponse> {
    const q = new URLSearchParams();
    if (params.limit) q.set('limit', String(params.limit));
    if (params.cursor) q.set('cursor', params.cursor);
    const qs = q.toString();
    const data = await getApiClient().get<RawEventList>(`/api/v1/events${qs ? `?${qs}` : ''}`);
    return {
      events: data.events.map(mapEvent),
      hasMore: data.has_more,
      nextCursor: data.next_cursor ?? null,
    };
  },

  async get(id: number): Promise<EventRecord> {
    return mapEvent(await getApiClient().get<RawEvent>(`/api/v1/events/${id}`));
  },

  async create(data: CreateEventRequest): Promise<EventRecord> {
    return mapEvent(await getApiClient().post<RawEvent>('/api/v1/events', buildEventBody(data)));
  },

  async update(id: number, data: UpdateEventRequest): Promise<EventRecord> {
    const raw = await getApiClient().put<RawEvent>(`/api/v1/events/${id}`, buildEventBody(data));
    return mapEvent(raw);
  },

  async remove(id: number): Promise<void> {
    await getApiClient().del<void>(`/api/v1/events/${id}`);
  },

  async instances(params: EventInstancesParams): Promise<EventInstancesResponse> {
    const q = new URLSearchParams();
    q.set('from', params.from);
    q.set('to', params.to);
    if (params.limit) q.set('limit', String(params.limit));
    const path = `/api/v1/events/instances?${q.toString()}`;
    const data = await getApiClient().get<RawInstanceList>(path);
    return {
      instances: data.instances.map(mapInstance),
      truncated: data.truncated,
    };
  },
};
