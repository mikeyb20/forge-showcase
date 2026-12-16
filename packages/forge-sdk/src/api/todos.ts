import { getApiClient } from '../configure.ts';
import { retryWhilePending } from './pending.ts';
import { NetworkError, SdkError } from '../errors.ts';

/**
 * To-dos (F-27): every signed-in user's own list, kept in Forge. Fix list 41: the automation
 * owner's list (source `automation`) is kept in Forge too, so changes are saved at once, and
 * synced with the automation repo's `state/todos.json` in the background (`TodoPage.sync`).
 * Ids are Forge's, as strings; an owner item also carries todos.py's id as `repoId`.
 */
export type TodoSource = 'forge' | 'automation';
/** `proposed` and `scheduled` occur on the automation owner's list only. */
export type TodoStatus = 'open' | 'done' | 'dropped' | 'proposed' | 'scheduled';
export type TodoListStatus = 'open' | 'done' | 'dropped';

export interface Todo {
  id: string;
  text: string;
  status: TodoStatus;
  /** One-time item: done closes it. Otherwise done counts and keeps it open. */
  once: boolean;
  /** RFC 3339 (forge) or YYYY-MM-DD (automation). */
  createdAt: string;
  updatedAt: string | null;
  /** Last time it was done, or null. */
  doneAt: string | null;
  doneCount: number;
  /** Open and untouched for 7+ days. */
  stale: boolean;
  source: TodoSource;
  /** Booked slot (YYYY-MM-DD, HH:MM), set with `todosApi.schedule`. Status is then `scheduled`. */
  scheduledDate?: string;
  start?: string;
  end?: string;
  /** The automation owner's items: todos.py's id ("t12") once synced. Also accepted as `id`. */
  repoId?: string;
}

/**
 * Fix list 41: how the owner's list stands with the automation repo. `synced`: nothing
 * waiting; `pending`: changes saved in Forge, about to be sent; `offline`: the repo can't be
 * reached (changes stay saved in Forge and go when it is back; `error` says why);
 * `needs_review`: the repo's todos.py changed and an admin must approve it in Settings
 * (audit S-01; changes stay saved in Forge); `off`: the server has no clone (read-only).
 */
export type TodoSyncState = 'synced' | 'pending' | 'offline' | 'needs_review' | 'off';
export interface TodoSync {
  state: TodoSyncState;
  /** Last good sync (RFC 3339), or null. */
  syncedAt: string | null;
  /** Changes saved in Forge and not yet in the repo. */
  pending: number;
  error: string | null;
}

export interface TodoPage {
  items: Todo[];
  hasMore: boolean;
  nextCursor: string | null;
  source: TodoSource;
  /** The owner's list without a clone on the server: changes are refused (503). */
  readOnly: boolean;
  /** The repo could not be reached; this is the last known list. */
  stale: boolean;
  fetchedAt: string | null;
  truncated: boolean;
  artifactUrl: string | null;
  /** The automation owner's list only; null for everyone else. */
  sync: TodoSync | null;
}

export interface TodoListParams {
  status?: TodoListStatus;
  cursor?: string;
  limit?: number;
}

/**
 * Give up waiting for a queued change (servers before fix list 41) after this long: they ran
 * one at a time, up to 20 s each, with up to 8 queued, 160 s worst case.
 */
export const TODO_JOB_WAIT_MS = 180_000;
const POLL_MIN_MS = 200;
const POLL_MAX_MS = 2_000;

type Raw = Record<string, unknown>;

function isRecord(v: unknown): v is Raw {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

const STATUSES: readonly TodoStatus[] = ['open', 'done', 'dropped', 'proposed', 'scheduled'];

/** Validate and map one server item. Throws on a shape the client can't show. */
export function mapTodo(raw: unknown): Todo {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.text !== 'string' ||
      !STATUSES.includes(raw.status as TodoStatus)) {
    throw new Error('Invalid to-do');
  }
  const t: Todo = {
    id: raw.id,
    text: raw.text,
    status: raw.status as TodoStatus,
    once: raw.once === true,
    createdAt: str(raw.created_at) ?? '',
    updatedAt: str(raw.updated_at),
    doneAt: str(raw.done_at),
    doneCount: typeof raw.done_count === 'number' ? raw.done_count : 0,
    stale: raw.stale === true,
    source: raw.source === 'automation' ? 'automation' : 'forge',
  };
  const date = str(raw.scheduled_date);
  if (date) t.scheduledDate = date;
  const start = str(raw.start);
  if (start) t.start = start;
  const end = str(raw.end);
  if (end) t.end = end;
  const repoId = str(raw.repo_id);
  if (repoId) t.repoId = repoId;
  return t;
}

const SYNC_STATES: readonly TodoSyncState[] = ['synced', 'pending', 'offline', 'needs_review', 'off'];

function mapSync(raw: unknown): TodoSync | null {
  if (!isRecord(raw) || !SYNC_STATES.includes(raw.state as TodoSyncState)) return null;
  return {
    state: raw.state as TodoSyncState,
    syncedAt: str(raw.synced_at),
    pending: typeof raw.pending === 'number' && raw.pending > 0 ? Math.floor(raw.pending) : 0,
    error: str(raw.error),
  };
}

export function mapTodoPage(raw: unknown): TodoPage {
  if (!isRecord(raw) || !Array.isArray(raw.items)) throw new Error('Invalid to-do list');
  return {
    items: raw.items.map(mapTodo),
    hasMore: raw.has_more === true,
    nextCursor: str(raw.next_cursor),
    source: raw.source === 'automation' ? 'automation' : 'forge',
    readOnly: raw.read_only === true,
    stale: raw.stale === true,
    fetchedAt: str(raw.fetched_at),
    truncated: raw.truncated === true,
    artifactUrl: str(raw.artifact_url),
    sync: mapSync(raw.sync),
  };
}

function pollDelay(v: unknown, fallback: number): number {
  const ms = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(POLL_MAX_MS, Math.max(POLL_MIN_MS, ms));
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A change answers with the item. Servers before fix list 41 answered the automation owner
 * with a queued job (`202 {job_id, poll_after_ms}`): then poll GET /todos/jobs/:id until the
 * item comes back. Errors (409, 503...) reject as the usual SdkError.
 */
async function settle(first: unknown): Promise<Todo> {
  if (!isRecord(first) || typeof first.job_id !== 'string') return mapTodo(first);
  const client = getApiClient();
  const path = `/api/v1/todos/jobs/${encodeURIComponent(first.job_id)}`;
  const deadline = Date.now() + TODO_JOB_WAIT_MS;
  let delay = pollDelay(first.poll_after_ms, POLL_MIN_MS);
  for (;;) {
    await wait(delay);
    const res = await client.get<unknown>(path);
    if (isRecord(res) && res.pending === true) {
      if (Date.now() >= deadline) throw new NetworkError('The to-do change took too long');
      delay = pollDelay(res.poll_after_ms, delay);
      continue;
    }
    return mapTodo(res);
  }
}

export const todosApi = {
  /** The caller's own list, newest first; pass `nextCursor` back for the next page. */
  async list(params: TodoListParams = {}): Promise<TodoPage> {
    const q = new URLSearchParams();
    if (params.status) q.set('status', params.status);
    if (params.cursor) q.set('cursor', params.cursor);
    if (params.limit) q.set('limit', String(params.limit));
    const qs = q.toString();
    // Item 27: the automation owner's first read after a server start answers 202 pending
    // while the list is fetched from GitHub; ask again.
    const path = `/api/v1/todos${qs ? `?${qs}` : ''}`;
    return mapTodoPage(await retryWhilePending(() => getApiClient().get<unknown>(path)));
  },

  /** Add one item (1 to 500 characters, one line). `once`: closes for good when done. */
  async add(text: string, once = false): Promise<Todo> {
    const body: Record<string, unknown> = { text };
    if (once) body.once = true;
    return settle(await getApiClient().post<unknown>('/api/v1/todos', body));
  },

  /** Tick it off. A reusable item comes back open with its done count raised. */
  async done(id: string): Promise<Todo> {
    return settle(await getApiClient().post<unknown>(`/api/v1/todos/${encodeURIComponent(id)}/done`));
  },

  async drop(id: string): Promise<Todo> {
    return settle(await getApiClient().post<unknown>(`/api/v1/todos/${encodeURIComponent(id)}/drop`));
  },

  /**
   * Undo a drop (or a one-time item's done): back on the open list with the same id.
   * 409 when it is already open or the same text is open again.
   */
  async restore(id: string): Promise<Todo> {
    return settle(await getApiClient().post<unknown>(`/api/v1/todos/${encodeURIComponent(id)}/restore`));
  },

  /**
   * Untick (fix list 33): take back the latest tick. A repeating item loses one completion
   * and `doneAt` goes back to the tick before; a done one-time item reopens.
   * 409 when there is no tick to take back or the item was dropped (use restore).
   */
  async undone(id: string): Promise<Todo> {
    return settle(await getApiClient().post<unknown>(`/api/v1/todos/${encodeURIComponent(id)}/undone`));
  },

  /**
   * Book an open item on a day (fix list 33, Calendar page). `date` YYYY-MM-DD, `start`/`end`
   * HH:MM 24 h, end after start. Booking a booked item moves it.
   */
  async schedule(id: string, slot: TodoSlot): Promise<Todo> {
    return settle(await getApiClient().post<unknown>(
      `/api/v1/todos/${encodeURIComponent(id)}/schedule`,
      { date: slot.date, start: slot.start, end: slot.end },
    ));
  },

  /** A booked item back on the open list. 409 when it is not booked. */
  async unschedule(id: string): Promise<Todo> {
    return settle(await getApiClient().post<unknown>(`/api/v1/todos/${encodeURIComponent(id)}/unschedule`));
  },
};

export interface TodoSlot {
  date: string;
  start: string;
  end: string;
}

/** The server's own words for a refused change (502 repo unreachable, 503 read-only, 409...). */
export function todoErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof SdkError && err.message) return err.message;
  return err instanceof Error && err.message ? err.message : fallback;
}

/** A change to one item (fix list 34; the phone's list too, D-131). */
export type TodoChange = 'done' | 'undone' | 'drop' | 'restore' | 'schedule' | 'unschedule';

function unbooked(t: Todo): Todo {
  const { scheduledDate: _d, start: _s, end: _e, ...rest } = t;
  return rest;
}

/**
 * Fix list 34: the item as the server will most likely return it, shown while the change
 * saves. The server's answer replaces it (real dates, counts and ids).
 */
export function predictTodo(t: Todo, change: TodoChange, now: Date = new Date(), slot?: TodoSlot): Todo {
  const stamp = now.toISOString();
  switch (change) {
    case 'done':
      // done clears a booking; a one-time item closes, a repeating one stays open.
      return {
        ...unbooked(t),
        status: t.once ? 'done' : 'open',
        doneAt: stamp,
        doneCount: t.doneCount + 1,
        stale: false,
        updatedAt: stamp,
      };
    case 'undone':
      return {
        ...t,
        status: t.status === 'done' ? 'open' : t.status,
        doneAt: null,
        doneCount: Math.max(0, t.doneCount - 1),
        updatedAt: stamp,
      };
    case 'drop':
      return { ...unbooked(t), status: 'dropped', updatedAt: stamp };
    case 'restore':
      return { ...unbooked(t), status: 'open', updatedAt: stamp };
    case 'schedule':
      return slot
        ? { ...t, status: 'scheduled', scheduledDate: slot.date, start: slot.start, end: slot.end, updatedAt: stamp }
        : t;
    case 'unschedule':
      return { ...unbooked(t), status: 'open', updatedAt: stamp };
  }
}

/** The calendar day (YYYY-MM-DD, local time) of a to-do timestamp: RFC 3339 or a bare date. */
export function todoDay(ts: string | null): string | null {
  if (!ts) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(ts)) return ts;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return localDay(d);
}

function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** A reusable item ticked off today: it stays on the list, so clients show it as done for the day. */
export function doneToday(t: Todo, now: Date = new Date()): boolean {
  return !t.once && t.status !== 'done' && t.status !== 'dropped' && todoDay(t.doneAt) === localDay(now);
}

/**
 * Ticked today (fix list 33): a repeating item done today, or a one-time item closed as done
 * today. Clicking a ticked box takes the tick back (`todosApi.undone`).
 */
export function tickedToday(t: Todo, now: Date = new Date()): boolean {
  if (t.status === 'dropped') return false;
  if (t.status === 'done') return todoDay(t.doneAt) === localDay(now);
  return doneToday(t, now);
}

/** The filter chips over one list (fix list 33). */
export type TodoView = 'today' | 'open' | 'booked' | 'done' | 'cleared';

const DONE_WINDOW_DAYS = 7;

function byBooking(a: Todo, b: Todo): number {
  return `${a.scheduledDate ?? ''} ${a.start ?? ''}`.localeCompare(`${b.scheduledDate ?? ''} ${b.start ?? ''}`);
}

/**
 * What one chip shows, from the open list (open, proposed, scheduled), the done list and
 * the dropped list. Today: everything not booked for a later day, plus what was ticked
 * today (one-time items stay until midnight); booked items first by time. Open: the
 * whole open list. Booked: booked items by day and time. Done: closed items and repeating
 * items ticked in the last 7 days, latest first. Cleared: the dropped list.
 */
export function todoView(
  view: TodoView,
  lists: { open: Todo[]; done?: Todo[]; dropped?: Todo[] },
  now: Date = new Date(),
): Todo[] {
  const today = localDay(now);
  const open = lists.open;
  const done = lists.done ?? [];
  switch (view) {
    case 'today': {
      const booked = open
        .filter((t) => t.status === 'scheduled' && (t.scheduledDate ?? '') <= today)
        .sort(byBooking);
      const rest = open.filter((t) => t.status !== 'scheduled');
      const closedToday = done.filter((t) => tickedToday(t, now) && !open.some((o) => o.id === t.id));
      return [...booked, ...rest, ...closedToday];
    }
    case 'open':
      return open;
    case 'booked':
      return open.filter((t) => t.status === 'scheduled').sort(byBooking);
    case 'done': {
      const cutoff = new Date(now);
      cutoff.setDate(cutoff.getDate() - DONE_WINDOW_DAYS);
      const since = localDay(cutoff);
      const repeating = open.filter((t) => !t.once && (todoDay(t.doneAt) ?? '') >= since);
      return [...done, ...repeating].sort((a, b) =>
        (todoDay(b.doneAt) ?? '').localeCompare(todoDay(a.doneAt) ?? ''));
    }
    case 'cleared':
      return lists.dropped ?? [];
  }
}
