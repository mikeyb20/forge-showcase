import { useCallback, useEffect, useRef, useState } from 'react';
import { SdkError, predictTodo, tickedToday, todoErrorMessage, todosApi } from '@forge/sdk';
import type { Todo, TodoPage, TodoSlot } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { notifyDataChanged, useOnDataChanged } from '../../state/dataChanges.ts';

const OPEN_LIMIT = 100;
const CLOSED_LIMIT = 50;
/** How long the Undo bar stays after a tick or a drop. */
export const UNDO_MS = 8000;

export { todoErrorMessage } from '@forge/sdk';

export interface UndoState {
  item: Todo;
  /** What the Undo button does: take the tick back, or restore a drop. */
  action: 'undone' | 'restore';
  label: string;
}

export interface TodosOptions {
  /** Load the done list with the open list (the widget's Today chip shows one-time items ticked today). */
  eagerDone?: boolean;
  /** Re-read every so often (ms). */
  refreshMs?: number;
}

// predictTodo moved to the SDK (D-131) so the phone's to-do list uses it too.
export { predictTodo, type TodoChange } from '@forge/sdk';

// ─── Changes still saving, shared by every view on the page (fix list 34) ───

const TEMP_PREFIX = 'new-';
let tempSeq = 0;
interface Pending {
  guess: Todo;
  count: number;
}
const pendingTodos = new Map<string, Pending>();
const chains = new Map<string, Promise<void>>();
const pendingEvents = new EventTarget();

/**
 * Fix list 41: saves that came back, numbered in the order they finished. A re-read that
 * was asked for before a save finished can answer with the item as it was before it, and
 * by then the item is no longer "saving", so the overlay above doesn't cover it: that is
 * how quick ticks used to flash back. Each read notes the number when it starts, and every
 * save finished after that is laid over its answer.
 */
interface Settled {
  item: Todo;
  seq: number;
  at: number;
}
const SETTLED_KEEP_MS = 60_000;
let saveSeq = 0;
const settled = new Map<string, Settled>();

function noteSaved(item: Todo): void {
  saveSeq += 1;
  settled.set(item.id, { item, seq: saveSeq, at: Date.now() });
}

/** Saves that finished after a read started at `since`, oldest first. */
function savedSince(since: number): Todo[] {
  const cutoff = Date.now() - SETTLED_KEEP_MS;
  for (const [id, s] of settled) {
    if (s.at < cutoff) settled.delete(id);
  }
  return [...settled.values()].filter((s) => s.seq > since).sort((a, b) => a.seq - b.seq).map((s) => s.item);
}

/** A new item whose save hasn't come back yet: it has no real id, so it can't be changed. */
export function isUnsavedTodo(id: string): boolean {
  return id.startsWith(TEMP_PREFIX);
}

/** Worth trying again: the server or the network failed, rather than refusing the change (4xx). */
function retryable(err: unknown): boolean {
  return !(err instanceof SdkError) || err.status === 0 || err.status === 429 || err.status >= 500;
}

/** One save of `id` finished; how many are still running for it. */
function finishOne(id: string): number {
  const p = pendingTodos.get(id);
  if (!p) return 0;
  if (p.count <= 1) {
    pendingTodos.delete(id);
    return 0;
  }
  p.count -= 1;
  return p.count;
}

/** Tests: forget every change still saving. */
export function resetPendingTodos(): void {
  pendingTodos.clear();
  chains.clear();
  settled.clear();
  saveSeq = 0;
  tempSeq = 0;
}

/**
 * One user's to-do list and every change to it (fix list 33), shared by the dashboard
 * widget, My day and the Calendar page. The open list loads on mount; the done and
 * dropped lists load when asked (`needDone`, `needDropped`) so My day stays at two
 * requests (NF-18). Every change tells the other views (AC-127).
 *
 * Fix list 34: a change shows at once and saves behind. `saving` holds the items still
 * saving; `busy` the new items that have no real id yet. A failed save puts the item back,
 * says why and offers `retry`. Fix list 41: the server saves every list, the automation
 * owner's too, in its database at once (the repo sync runs behind it, see `page.sync`), and
 * a re-read never undoes a save that finished while it was on its way.
 */
export function useTodos({ eagerDone = false, refreshMs }: TodosOptions = {}) {
  const [page, setPage] = useState<TodoPage | null>(null);
  const [done, setDone] = useState<Todo[] | null>(null);
  const [dropped, setDropped] = useState<Todo[] | null>(null);
  const [wantDone, setWantDone] = useState(eagerDone);
  const [wantDropped, setWantDropped] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState<ReadonlySet<string>>(() => new Set(pendingTodos.keys()));
  const [undo, setUndo] = useState<UndoState | null>(null);

  /** Put a changed item where it now belongs in the lists held here. */
  const place = useCallback((item: Todo) => {
    const onOpen = item.status !== 'done' && item.status !== 'dropped';
    setPage((p) => {
      if (!p) return p;
      const rest = p.items.filter((x) => x.id !== item.id);
      const had = rest.length !== p.items.length;
      if (!onOpen) return { ...p, items: rest };
      return { ...p, items: had ? p.items.map((x) => (x.id === item.id ? item : x)) : [item, ...rest] };
    });
    setDone((d) => {
      // Not loaded yet (My day): still keep a one-time item ticked here, so Today shows it.
      if (!d) return item.status === 'done' ? [item] : d;
      const rest = d.filter((x) => x.id !== item.id);
      return item.status === 'done' ? [item, ...rest] : rest;
    });
    setDropped((d) => {
      if (!d) return d;
      const rest = d.filter((x) => x.id !== item.id);
      return item.status === 'dropped' ? [item, ...rest] : rest;
    });
  }, []);

  /** Take an item out of every list (a new item once saved or failed). */
  const remove = useCallback((id: string) => {
    setPage((p) => (p ? { ...p, items: p.items.filter((x) => x.id !== id) } : p));
    setDone((d) => (d ? d.filter((x) => x.id !== id) : d));
    setDropped((d) => (d ? d.filter((x) => x.id !== id) : d));
  }, []);

  // A re-read while a change is still saving would show the item as it was: lay the
  // changes still saving (from any view on the page) back over it. `since`: the read's
  // start (fix list 41); saves that finished after it go over it too.
  const overlay = useCallback((since?: number) => {
    // A new item saved (or failed) in another view: its stand-in goes here too.
    const gone = (x: Todo) => isUnsavedTodo(x.id) && !pendingTodos.has(x.id);
    setPage((p) => (p && p.items.some(gone) ? { ...p, items: p.items.filter((x) => !gone(x)) } : p));
    if (since !== undefined) savedSince(since).forEach(place);
    pendingTodos.forEach((p) => place(p.guess));
    setSaving(new Set(pendingTodos.keys()));
  }, [place]);
  const onPendingChange = useCallback(() => overlay(), [overlay]);
  useEffect(() => {
    pendingEvents.addEventListener('change', onPendingChange);
    return () => pendingEvents.removeEventListener('change', onPendingChange);
  }, [onPendingChange]);

  // keepError: a re-read after a failed change keeps that change's message up (item 20).
  const loadOpen = useCallback(async (keepError = false) => {
    setLoading(true);
    const since = saveSeq;
    try {
      setPage(await todosApi.list({ status: 'open', limit: OPEN_LIMIT }));
      overlay(since);
      if (!keepError) setError('');
    } catch (err) {
      setError(todoErrorMessage(err, 'Could not load to-dos'));
      logger.error('dashboard', 'To-dos fetch failed', err);
    } finally {
      setLoading(false);
    }
  }, [overlay]);

  const loadDone = useCallback(async () => {
    const since = saveSeq;
    try {
      setDone((await todosApi.list({ status: 'done', limit: CLOSED_LIMIT })).items);
      overlay(since);
    } catch (err) {
      logger.error('dashboard', 'Done to-dos fetch failed', err);
      setDone((d) => d ?? []);
    }
  }, [overlay]);

  const loadDropped = useCallback(async () => {
    const since = saveSeq;
    try {
      setDropped((await todosApi.list({ status: 'dropped', limit: CLOSED_LIMIT })).items);
      overlay(since);
    } catch (err) {
      logger.error('dashboard', 'Cleared to-dos fetch failed', err);
      setDropped((d) => d ?? []);
    }
  }, [overlay]);

  const reload = useCallback(async (keepError = false) => {
    await Promise.all([
      loadOpen(keepError),
      wantDone ? loadDone() : Promise.resolve(),
      wantDropped ? loadDropped() : Promise.resolve(),
    ]);
  }, [loadOpen, loadDone, loadDropped, wantDone, wantDropped]);
  const reloadRef = useRef(reload);
  useEffect(() => {
    reloadRef.current = reload;
  });

  useEffect(() => {
    void loadOpen();
    if (!refreshMs) return;
    const t = setInterval(() => void loadOpen(true), refreshMs);
    return () => clearInterval(t);
  }, [loadOpen, refreshMs]);
  useEffect(() => {
    if (wantDone) void loadDone();
  }, [wantDone, loadDone]);
  useEffect(() => {
    if (wantDropped) void loadDropped();
  }, [wantDropped, loadDropped]);
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo]);

  useOnDataChanged('todos', () => void reload());

  const readOnly = page?.readOnly === true;

  /**
   * One change, shown at once (fix list 34). `guess` (the item as it will be) goes on
   * screen now and the save runs behind it; changes to one item save one after another,
   * in the order made. A failed save puts `before` back (or takes a new item off), says
   * why, offers Retry and re-reads the list. Returns the guess, or null when read-only.
   */
  const run = (
    before: Todo | null,
    guess: Todo,
    fallback: string,
    save: () => Promise<Todo>,
    onFail?: () => void,
  ): Todo | null => {
    if (readOnly) return null;
    const id = guess.id;
    pendingTodos.set(id, { guess, count: (pendingTodos.get(id)?.count ?? 0) + 1 });
    place(guess);
    setError('');
    setRetry(null);
    pendingEvents.dispatchEvent(new Event('change'));

    const prev = chains.get(id) ?? Promise.resolve();
    const next = prev.then(async () => {
      try {
        const item = await save();
        noteSaved(item);
        // Later changes to the same item are still saving: keep showing the latest guess.
        if (finishOne(id) === 0) place(item);
        notifyDataChanged('todos');
      } catch (err) {
        finishOne(id);
        if (before) place(before);
        else remove(id);
        setUndo((u) => (u?.item.id === id ? null : u));
        setError(todoErrorMessage(err, fallback));
        if (retryable(err)) setRetry(() => () => void run(before, guess, fallback, save, onFail));
        logger.error('dashboard', `To-do change failed: ${fallback}`, err);
        onFail?.();
        // Item 20: after a 502 the change may still have reached the repo. Re-read, keep the message.
        if (err instanceof SdkError && err.status === 502) void reloadRef.current(true);
      } finally {
        pendingEvents.dispatchEvent(new Event('change'));
      }
    });
    chains.set(id, next);
    void next.then(() => {
      if (chains.get(id) === next) chains.delete(id);
    });
    return guess;
  };

  /** `onFail` hands the text back when the save fails (AC-116: a duplicate keeps the text). */
  const add = async (text: string, repeats: boolean, onFail?: (text: string) => void): Promise<boolean> => {
    if (readOnly) return false;
    const temp: Todo = {
      id: `${TEMP_PREFIX}${++tempSeq}`,
      text,
      status: 'open',
      once: !repeats,
      createdAt: new Date().toISOString(),
      updatedAt: null,
      doneAt: null,
      doneCount: 0,
      stale: false,
      source: page?.source ?? 'forge',
    };
    // The real id comes back with the save: the new item takes the temporary one's place.
    run(null, temp, 'Could not add the to-do', async () => {
      const item = await todosApi.add(text, !repeats);
      remove(temp.id);
      return item;
    }, onFail && (() => onFail(text)));
    return true;
  };

  /** Tick, or take back today's tick when it is already ticked. */
  const toggle = async (t: Todo, now: Date = new Date()) => {
    if (tickedToday(t, now)) {
      const item = run(t, predictTodo(t, 'undone', now), 'Could not untick it', () => todosApi.undone(t.id));
      if (item) setUndo((u) => (u?.item.id === t.id ? null : u));
      return;
    }
    const item = run(t, predictTodo(t, 'done', now), 'Could not tick it off', () => todosApi.done(t.id));
    if (item) setUndo({ item, action: 'undone', label: 'Done' });
  };

  const drop = async (t: Todo) => {
    const item = run(t, predictTodo(t, 'drop'), 'Could not clear it', () => todosApi.drop(t.id));
    if (item) setUndo({ item, action: 'restore', label: 'Cleared' });
  };

  const restore = async (t: Todo) => {
    const item = run(t, predictTodo(t, 'restore'), 'Could not put it back', () => todosApi.restore(t.id));
    if (item) setUndo((u) => (u?.item.id === t.id ? null : u));
  };

  const undoLast = async () => {
    if (!undo) return;
    const { item, action } = undo;
    const back = action === 'undone'
      ? run(item, predictTodo(item, 'undone'), 'Could not undo it', () => todosApi.undone(item.id))
      : run(item, predictTodo(item, 'restore'), 'Could not undo it', () => todosApi.restore(item.id));
    if (back) setUndo(null);
  };

  const schedule = async (t: Todo, slot: TodoSlot) =>
    run(t, predictTodo(t, 'schedule', new Date(), slot), 'Could not book it', () => todosApi.schedule(t.id, slot));

  const unschedule = async (t: Todo) =>
    run(t, predictTodo(t, 'unschedule'), 'Could not unbook it', () => todosApi.unschedule(t.id));

  const busy: ReadonlySet<string> = new Set([...saving].filter(isUnsavedTodo));

  return {
    page,
    open: page?.items ?? [],
    done,
    dropped,
    error,
    retry,
    loading,
    busy,
    saving,
    readOnly,
    undo,
    reload,
    needDone: () => setWantDone(true),
    needDropped: () => setWantDropped(true),
    add,
    toggle,
    drop,
    restore,
    undoLast,
    schedule,
    unschedule,
  };
}

export type TodosState = ReturnType<typeof useTodos>;
