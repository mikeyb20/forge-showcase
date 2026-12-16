import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { eventsApi } from './events.ts';

const rawEvent = {
  id: 7,
  owner_id: 3,
  title: 'Standup',
  description: 'daily',
  start_local: '2026-03-02T09:00:00',
  end_local: '2026-03-02T09:30:00',
  timezone: 'America/New_York',
  all_day: false,
  rrule: 'FREQ=WEEKLY;BYDAY=MO',
  start_utc: '2026-03-02T14:00:00.000Z',
  created_at: '2026-03-01T00:00:00.000Z',
  updated_at: '2026-03-01T00:00:00.000Z',
};

const rawInstance = {
  event_id: 7,
  start_utc: '2026-03-02T14:00:00.000Z',
  end_utc: '2026-03-02T14:30:00.000Z',
  title: 'Standup',
  description: 'daily',
  all_day: false,
  rrule: 'FREQ=WEEKLY;BYDAY=MO',
};

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.post.mockReset();
  mockClient.put.mockReset();
  mockClient.del.mockReset();
});

describe('eventsApi.list', () => {
  test('maps rows to camelCase + pagination fields', async () => {
    mockClient.get.mockResolvedValue({ events: [rawEvent], has_more: true, next_cursor: 'c1' });
    const res = await eventsApi.list();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/events');
    expect(res.events[0]).toEqual({
      id: 7,
      ownerId: 3,
      title: 'Standup',
      description: 'daily',
      startLocal: '2026-03-02T09:00:00',
      endLocal: '2026-03-02T09:30:00',
      timezone: 'America/New_York',
      allDay: false,
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      startUtc: '2026-03-02T14:00:00.000Z',
      createdAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-01T00:00:00.000Z',
    });
    expect(res.hasMore).toBe(true);
    expect(res.nextCursor).toBe('c1');
  });

  test('forwards limit + cursor; missing next_cursor → null', async () => {
    mockClient.get.mockResolvedValue({ events: [], has_more: false });
    const res = await eventsApi.list({ limit: 10, cursor: 'abc,3' });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/events?limit=10&cursor=abc%2C3');
    expect(res.nextCursor).toBeNull();
  });
});

describe('eventsApi.get', () => {
  test('maps a single event', async () => {
    mockClient.get.mockResolvedValue(rawEvent);
    const res = await eventsApi.get(7);
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/events/7');
    expect(res.startUtc).toBe('2026-03-02T14:00:00.000Z');
    expect(res.rrule).toBe('FREQ=WEEKLY;BYDAY=MO');
  });
});

describe('eventsApi.create', () => {
  test('sends snake_case body and omits undefined fields', async () => {
    mockClient.post.mockResolvedValue(rawEvent);
    await eventsApi.create({
      title: 'Standup',
      startLocal: '2026-03-02T09:00:00',
      endLocal: '2026-03-02T09:30:00',
      timezone: 'America/New_York',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
    });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/events', {
      title: 'Standup',
      start_local: '2026-03-02T09:00:00',
      end_local: '2026-03-02T09:30:00',
      timezone: 'America/New_York',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
    });
  });

  test('forwards all_day and a null rrule when provided', async () => {
    mockClient.post.mockResolvedValue(rawEvent);
    await eventsApi.create({
      title: 'X',
      startLocal: '2026-03-02T09:00:00',
      endLocal: '2026-03-02T10:00:00',
      allDay: true,
      rrule: null,
    });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/events', {
      title: 'X',
      start_local: '2026-03-02T09:00:00',
      end_local: '2026-03-02T10:00:00',
      all_day: true,
      rrule: null,
    });
  });
});

describe('eventsApi.update', () => {
  test('sends only the provided fields, mapped to snake_case', async () => {
    mockClient.put.mockResolvedValue(rawEvent);
    await eventsApi.update(7, { timezone: 'UTC' });
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/events/7', { timezone: 'UTC' });
  });
});

describe('eventsApi.remove', () => {
  test('calls del on the event path', async () => {
    mockClient.del.mockResolvedValue(undefined);
    await eventsApi.remove(7);
    expect(mockClient.del).toHaveBeenCalledWith('/api/v1/events/7');
  });
});

describe('eventsApi.instances', () => {
  test('builds from/to/limit query and maps instances', async () => {
    mockClient.get.mockResolvedValue({ instances: [rawInstance], truncated: true });
    const res = await eventsApi.instances({
      from: '2026-03-01T00:00:00Z',
      to: '2026-03-31T00:00:00Z',
      limit: 100,
    });
    expect(mockClient.get).toHaveBeenCalledWith(
      '/api/v1/events/instances?from=2026-03-01T00%3A00%3A00Z' +
        '&to=2026-03-31T00%3A00%3A00Z&limit=100',
    );
    expect(res.instances[0]).toEqual({
      eventId: 7,
      startUtc: '2026-03-02T14:00:00.000Z',
      endUtc: '2026-03-02T14:30:00.000Z',
      title: 'Standup',
      description: 'daily',
      allDay: false,
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
    });
    expect(res.truncated).toBe(true);
  });
});
