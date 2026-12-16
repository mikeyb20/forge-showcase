// E12: the phone's simple to-do list (More > To-dos): the open list plus what was ticked
// today, tick, untick, add. A change shows at once (the SDK's predictTodo, as on the web)
// and the server's answer replaces it; a refused change puts the item back as it was.
import { predictTodo, tickedToday, todoErrorMessage, todoView, type Todo } from '@forge/sdk';

/** The two lists the screen reads: open (open, proposed, scheduled) and done. */
export interface TodoLists {
  open: Todo[];
  done: Todo[];
}

export interface TodoRow {
  todo: Todo;
  ticked: boolean;
}

const isDone = (t: Todo) => t.status === 'done';
const isOpen = (t: Todo) => t.status !== 'done' && t.status !== 'dropped';

/**
 * What the list shows: the web's Today view (nothing booked for a later day, nothing
 * dropped), unticked first in list order, then what was ticked today.
 */
export function todoRows(lists: TodoLists, now: Date = new Date()): TodoRow[] {
  const all = [...lists.open, ...lists.done.filter((d) => !lists.open.some((o) => o.id === d.id))];
  const shown = todoView('today', { open: all.filter(isOpen), done: all.filter(isDone) }, now);
  const rows = shown.map((todo) => ({ todo, ticked: tickedToday(todo, now) }));
  return [...rows.filter((r) => !r.ticked), ...rows.filter((r) => r.ticked)];
}

/** `lists` with one item replaced (or put back), wherever it is. */
export function withTodo(lists: TodoLists, item: Todo): TodoLists {
  const replace = (xs: Todo[]) => xs.map((t) => (t.id === item.id ? item : t));
  return { open: replace(lists.open), done: replace(lists.done) };
}

export function todoById(lists: TodoLists, id: string): Todo | undefined {
  return lists.open.find((t) => t.id === id) ?? lists.done.find((t) => t.id === id);
}

export interface TodoStore {
  get: () => TodoLists;
  set: (fn: (lists: TodoLists) => TodoLists) => void;
}

/**
 * Tick (`done`) or untick (`undone`) one item: show the change at once, save it with `call`,
 * then show the server's answer. Resolves to null, or the reason when the save failed (the
 * item is then back as it was).
 */
export async function changeTodo(
  store: TodoStore,
  id: string,
  change: 'done' | 'undone',
  call: (id: string) => Promise<Todo>,
  now: Date = new Date(),
): Promise<string | null> {
  const before = todoById(store.get(), id);
  if (!before) return null;
  store.set((l) => withTodo(l, predictTodo(before, change, now)));
  try {
    const saved = await call(id);
    store.set((l) => withTodo(l, saved));
    return null;
  } catch (e) {
    store.set((l) => withTodo(l, before));
    return todoErrorMessage(e, change === 'done' ? 'Could not tick it off' : 'Could not untick it');
  }
}
