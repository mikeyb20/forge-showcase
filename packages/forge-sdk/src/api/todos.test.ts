import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { BadGatewayError, NetworkError } from '../errors.ts';
import { doneToday, mapTodo, mapTodoPage, tickedToday, todoDay, todoView, todosApi, TODO_JOB_WAIT_MS } from './todos.ts';

const forgeItem = {
  id: '12', text: 'Call the dentist', status: 'open', once: false,
  created_at: '2026-12-08T15:00:00.000Z', updated_at: '2026-12-08T15:00:00.000Z',
  done_at: null, done_count: 0, stale: false, source: 'forge',
};
const repoItem = {
  id: 't4', text: 'Short workout', status: 'open', once: false, created_at: '2026-11-20',
  updated_at: null, done_at: '2026-12-08', done_count: 4, stale: false, source: 'automation',
};

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.post.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('mapTodo / mapTodoPage (AC-116)', () => {
  test('maps an item to camelCase with a string id', () => {
    expect(mapTodo(forgeItem)).toEqual({
      id: '12', text: 'Call the dentist', status: 'open', once: false,
      createdAt: '2026-12-08T15:00:00.000Z', updatedAt: '2026-12-08T15:00:00.000Z',
      doneAt: null, doneCount: 0, stale: false, source: 'forge',
    });
  });

  test('keeps a booked slot on an automation item', () => {
    const t = mapTodo({ ...repoItem, status: 'scheduled', scheduled_date: '2026-12-10', start: '18:00', end: '19:30' });
    expect(t).toMatchObject({ source: 'automation', scheduledDate: '2026-12-10', start: '18:00', end: '19:30' });
  });

  test('rejects a shape it cannot show', () => {
    expect(() => mapTodo({ id: 12, text: 'x', status: 'open' })).toThrow('Invalid to-do');
    expect(() => mapTodo({ id: '1', text: 'x', status: 'pending' })).toThrow('Invalid to-do');
    expect(() => mapTodoPage({ items: 'nope' })).toThrow('Invalid to-do list');
  });

  test('maps the page envelope, including stale and read-only (AC-119)', () => {
    const p = mapTodoPage({
      items: [repoItem], has_more: true, next_cursor: 't4', source: 'automation',
      read_only: true, stale: true, fetched_at: '2026-12-08T10:00:00Z', truncated: false,
      artifact_url: 'https://claude.ai/artifact/abc',
    });
    expect(p).toMatchObject({
      hasMore: true, nextCursor: 't4', source: 'automation', readOnly: true, stale: true,
      fetchedAt: '2026-12-08T10:00:00Z', artifactUrl: 'https://claude.ai/artifact/abc',
    });
    expect(p.items[0]?.doneCount).toBe(4);
    expect(p.sync).toBeNull();
  });

  test('fix list 41: maps the owner list\'s sync state and an item\'s repo id', () => {
    const p = mapTodoPage({
      items: [{ ...forgeItem, source: 'automation', repo_id: 't12' }], has_more: false, source: 'automation',
      read_only: false, stale: true, fetched_at: '2026-12-10T10:00:00Z', truncated: false,
      sync: { state: 'offline', synced_at: '2026-12-10T10:00:00Z', pending: 3, error: 'Could not reach the automation repo.' },
    });
    expect(p.sync).toEqual({
      state: 'offline', syncedAt: '2026-12-10T10:00:00Z', pending: 3, error: 'Could not reach the automation repo.',
    });
    expect(p.items[0]).toMatchObject({ id: '12', repoId: 't12', source: 'automation' });
    expect(mapTodo(forgeItem).repoId).toBeUndefined();
    // An unknown or malformed sync object is ignored rather than shown wrong.
    expect(mapTodoPage({ items: [], sync: { state: 'weird' } }).sync).toBeNull();
    expect(mapTodoPage({ items: [], sync: { state: 'pending', pending: -2 } }).sync)
      .toEqual({ state: 'pending', syncedAt: null, pending: 0, error: null });
  });
});

describe('todosApi.list (AC-116)', () => {
  test('asks for the own list with status, cursor and limit', async () => {
    mockClient.get.mockResolvedValue({ items: [forgeItem], has_more: false, source: 'forge' });
    await todosApi.list();
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/todos');
    await todosApi.list({ status: 'done', cursor: '2026-12-08T15:00:00.1+00,12', limit: 20 });
    expect(mockClient.get).toHaveBeenLastCalledWith(
      '/api/v1/todos?status=done&cursor=2026-12-08T15%3A00%3A00.1%2B00%2C12&limit=20',
    );
  });
});

describe('todosApi changes (AC-116, AC-117, AC-120)', () => {
  test('add posts the text and once, and returns the item at once for a Forge list', async () => {
    mockClient.post.mockResolvedValue(forgeItem);
    const t = await todosApi.add('Call the dentist');
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/todos', { text: 'Call the dentist' });
    expect(t.id).toBe('12');
    await todosApi.add('Renew passport', true);
    expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/todos', { text: 'Renew passport', once: true });
    expect(mockClient.get).not.toHaveBeenCalled();
  });

  test('done and drop encode the id', async () => {
    mockClient.post.mockResolvedValue(forgeItem);
    await todosApi.done('12');
    expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/todos/12/done');
    await todosApi.drop('t/1');
    expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/todos/t%2F1/drop');
  });

  test('a queued automation change is polled until the repo answers (AC-118, AC-120)', async () => {
    vi.useFakeTimers();
    mockClient.post.mockResolvedValue({ job_id: 'abc', poll_after_ms: 500 });
    mockClient.get
      .mockResolvedValueOnce({ pending: true, poll_after_ms: 500 })
      .mockResolvedValueOnce(repoItem);
    const p = todosApi.done('t4');
    await vi.advanceTimersByTimeAsync(1_000);
    const t = await p;
    expect(mockClient.get).toHaveBeenCalledTimes(2);
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/todos/jobs/abc');
    expect(t).toMatchObject({ id: 't4', status: 'open', doneCount: 4, source: 'automation' });
  });

  test('Fix 34 with no poll hint the first check comes after 200 ms', async () => {
    vi.useFakeTimers();
    mockClient.post.mockResolvedValue({ job_id: 'abc' });
    mockClient.get.mockResolvedValue(repoItem);
    const p = todosApi.done('t4');
    await vi.advanceTimersByTimeAsync(199);
    expect(mockClient.get).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mockClient.get).toHaveBeenCalledTimes(1);
    await p;
  });

  test('a failed job rejects with its error (AC-119)', async () => {
    vi.useFakeTimers();
    mockClient.post.mockResolvedValue({ job_id: 'abc', poll_after_ms: 200 });
    mockClient.get.mockRejectedValue(new BadGatewayError('Could not save the change'));
    const p = todosApi.add('Thing');
    const caught = p.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(300);
    expect(await caught).toBeInstanceOf(BadGatewayError);
  });

  test('gives up after the wait limit', async () => {
    vi.useFakeTimers();
    mockClient.post.mockResolvedValue({ job_id: 'abc', poll_after_ms: 2000 });
    mockClient.get.mockResolvedValue({ pending: true, poll_after_ms: 2000 });
    const caught = todosApi.add('Slow').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(TODO_JOB_WAIT_MS + 5_000);
    expect(await caught).toBeInstanceOf(NetworkError);
  });
});

describe('Fix 2 restore and done-today', () => {
  beforeEach(() => mockClient.post.mockReset());

  test('restore posts to the restore route with the id encoded', async () => {
    mockClient.post.mockResolvedValue({ id: 't/1', text: 'x', status: 'open' });
    const t = await todosApi.restore('t/1');
    expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/todos/t%2F1/restore');
    expect(t.status).toBe('open');
  });

  test('todoDay reads bare dates and RFC 3339 in local time', () => {
    expect(todoDay('2026-12-08')).toBe('2026-12-08');
    expect(todoDay(null)).toBeNull();
    expect(todoDay('nope')).toBeNull();
    const d = new Date(2026, 11, 8, 23, 30);
    expect(todoDay(d.toISOString())).toBe('2026-12-08');
  });

  test('doneToday: reusable item done today only', () => {
    const now = new Date(2026, 11, 8, 12, 0);
    const base = {
      id: 't1', text: 'x', status: 'open' as const, once: false, createdAt: '', updatedAt: null,
      doneAt: '2026-12-08', doneCount: 1, stale: false, source: 'automation' as const,
    };
    expect(doneToday(base, now)).toBe(true);
    expect(doneToday({ ...base, doneAt: '2026-12-07' }, now)).toBe(false);
    expect(doneToday({ ...base, once: true }, now)).toBe(false);
    expect(doneToday({ ...base, doneAt: null }, now)).toBe(false);
  });
});

describe('fix list 33: undone, schedule, unschedule', () => {
  test('undone posts to /undone and maps the item', async () => {
    mockClient.post.mockResolvedValueOnce({ ...repoItem, done_count: 3 });
    const t = await todosApi.undone('t4');
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/todos/t4/undone');
    expect(t.doneCount).toBe(3);
  });

  test('schedule posts the slot and maps the booking', async () => {
    mockClient.post.mockResolvedValueOnce({
      ...repoItem, status: 'scheduled', scheduled_date: '2026-12-11', start: '19:00', end: '20:00',
    });
    const t = await todosApi.schedule('t4', { date: '2026-12-11', start: '19:00', end: '20:00' });
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/todos/t4/schedule',
      { date: '2026-12-11', start: '19:00', end: '20:00' });
    expect(t).toMatchObject({ status: 'scheduled', scheduledDate: '2026-12-11', start: '19:00', end: '20:00' });
  });

  test('unschedule posts to /unschedule; a queued owner change is polled', async () => {
    vi.useFakeTimers();
    mockClient.post.mockResolvedValueOnce({ job_id: 'j1', poll_after_ms: 200 });
    mockClient.get.mockResolvedValueOnce({ ...repoItem });
    const p = todosApi.unschedule('t4');
    await vi.advanceTimersByTimeAsync(250);
    expect((await p).status).toBe('open');
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/todos/t4/unschedule');
  });
});

describe('fix list 33: tickedToday and todoView', () => {
  const now = new Date(2026, 11, 9, 15, 0);
  const item = (over: Partial<ReturnType<typeof mapTodo>>) => ({ ...mapTodo(repoItem), doneAt: null, doneCount: 0, ...over });
  const rep = item({ id: 't1', text: 'Workout', doneAt: '2026-12-09', doneCount: 2 });
  const plain = item({ id: 't2', text: 'Garage' });
  const bookedToday = item({ id: 't3', status: 'scheduled', scheduledDate: '2026-12-09', start: '19:00', end: '20:00' });
  const bookedLater = item({ id: 't4', status: 'scheduled', scheduledDate: '2026-12-12', start: '08:00', end: '09:00' });
  const bookedPast = item({ id: 't5', status: 'scheduled', scheduledDate: '2026-12-07', start: '10:00', end: '11:00' });
  const onceDoneToday = item({ id: 't6', once: true, status: 'done', doneAt: '2026-12-09', doneCount: 1 });
  const onceDoneOld = item({ id: 't7', once: true, status: 'done', doneAt: '2026-11-30', doneCount: 1 });
  const dropped = item({ id: 't8', status: 'dropped' });
  const open = [rep, plain, bookedToday, bookedLater, bookedPast];
  const lists = { open, done: [onceDoneToday, onceDoneOld], dropped: [dropped] };
  const ids = (ts: { id: string }[]) => ts.map((t) => t.id);

  test('ticked today: a repeating item done today, a one-time item closed today', () => {
    expect(tickedToday(rep, now)).toBe(true);
    expect(tickedToday(plain, now)).toBe(false);
    expect(tickedToday(onceDoneToday, now)).toBe(true);
    expect(tickedToday(onceDoneOld, now)).toBe(false);
    expect(tickedToday(dropped, now)).toBe(false);
  });

  test('Today: booked today and overdue first by time, then unbooked, then one-time ticked today', () => {
    expect(ids(todoView('today', lists, now))).toEqual(['t5', 't3', 't1', 't2', 't6']);
  });

  test('Open, Booked, Done, Cleared', () => {
    expect(ids(todoView('open', lists, now))).toEqual(['t1', 't2', 't3', 't4', 't5']);
    expect(ids(todoView('booked', lists, now))).toEqual(['t5', 't3', 't4']);
    expect(ids(todoView('done', lists, now))).toEqual(['t6', 't1', 't7']);
    expect(ids(todoView('cleared', lists, now))).toEqual(['t8']);
    expect(todoView('cleared', { open }, now)).toEqual([]);
  });
});
