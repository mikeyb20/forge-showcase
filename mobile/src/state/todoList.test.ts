import { describe, expect, test } from 'vitest';
import { SdkError, type Todo } from '@forge/sdk';
import { changeTodo, todoRows, type TodoLists } from './todoList.ts';

const NOW = new Date('2026-12-15T15:00:00');
function todo(id: string, over: Partial<Todo> = {}): Todo {
  return {
    id, text: `item ${id}`, status: 'open', once: false, createdAt: '2026-12-10T10:00:00Z', updatedAt: null,
    doneAt: null, doneCount: 0, stale: false, source: 'forge', ...over,
  };
}

/** A tiny store like the screen's useState. */
function store(start: TodoLists) {
  let lists = start;
  const seen: TodoLists[] = [];
  return {
    get: () => lists,
    set: (fn: (l: TodoLists) => TodoLists) => {
      lists = fn(lists);
      seen.push(lists);
    },
    seen,
  };
}

describe('E12 phone to-do list', () => {
  test('To-dos: tick moves the item and a failed save puts it back (E12)', async () => {
    const s = store({ open: [todo('1'), todo('2', { once: true }), todo('3')], done: [] });
    expect(todoRows(s.get(), NOW).map((r) => [r.todo.id, r.ticked])).toEqual([['1', false], ['2', false], ['3', false]]);

    // The tick shows at once: the item moves down among the ticked ones.
    let release!: (t: Todo) => void;
    const saving = changeTodo(s, '2', 'done', () => new Promise<Todo>((r) => { release = r; }), NOW);
    expect(todoRows(s.get(), NOW).map((r) => [r.todo.id, r.ticked])).toEqual([['1', false], ['3', false], ['2', true]]);
    release(todo('2', { once: true, status: 'done', doneAt: '2026-12-15T15:00:01', doneCount: 1 }));
    expect(await saving).toBeNull();
    expect(todoRows(s.get(), NOW).map((r) => [r.todo.id, r.ticked])).toEqual([['1', false], ['3', false], ['2', true]]);

    // A refused save puts the item back as it was, with the server's words.
    const failed = await changeTodo(s, '1', 'done', async () => {
      throw new SdkError(503, 'The list is read-only right now');
    }, NOW);
    expect(failed).toBe('The list is read-only right now');
    expect(todoRows(s.get(), NOW).map((r) => [r.todo.id, r.ticked])).toEqual([['1', false], ['3', false], ['2', true]]);
    expect(s.get().open.find((t) => t.id === '1')).toEqual(todo('1'));
  });

  test('untick: a repeating item ticked today comes back unticked', async () => {
    const s = store({ open: [todo('1', { doneAt: '2026-12-15T09:00:00', doneCount: 3 })], done: [] });
    expect(todoRows(s.get(), NOW)[0]?.ticked).toBe(true);
    await changeTodo(s, '1', 'undone', async () => todo('1', { doneAt: '2026-12-10T09:00:00', doneCount: 2 }), NOW);
    expect(todoRows(s.get(), NOW).map((r) => [r.todo.id, r.ticked])).toEqual([['1', false]]);
  });

  test('add puts the new item on top; booked-later and dropped items are not shown', async () => {
    const s = store({
      open: [todo('1'), todo('9', { status: 'scheduled', scheduledDate: '2026-12-20', start: '10:00', end: '11:00' })],
      done: [todo('8', { once: true, status: 'done', doneAt: '2026-12-01T10:00:00' })],
    });
    expect(todoRows(s.get(), NOW).map((r) => r.todo.id)).toEqual(['1']);
    s.set((l) => ({ ...l, open: [todo('5'), ...l.open] }));
    expect(todoRows(s.get(), NOW).map((r) => r.todo.id)).toEqual(['5', '1']);
  });
});
