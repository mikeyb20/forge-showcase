import { beforeEach, describe, expect, test, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BadGatewayError, ConflictError, todosApi } from '@forge/sdk';
import type { Todo, TodoPage } from '@forge/sdk';
import { TodosWidget } from './TodosWidget.tsx';
import { resetPendingTodos } from '../todos/useTodos.ts';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  todosApi: {
    list: vi.fn(), add: vi.fn(), done: vi.fn(), drop: vi.fn(), restore: vi.fn(),
    undone: vi.fn(), schedule: vi.fn(), unschedule: vi.fn(),
  },
}));

const mockApi = vi.mocked(todosApi);

function todo(over: Partial<Todo> = {}): Todo {
  return {
    id: '1', text: 'Call the dentist', status: 'open', once: false,
    createdAt: '2026-12-08T15:00:00Z', updatedAt: '2026-12-08T15:00:00Z',
    doneAt: null, doneCount: 0, stale: false, source: 'forge', ...over,
  };
}

function page(items: Todo[], over: Partial<TodoPage> = {}): TodoPage {
  return {
    items, hasMore: false, nextCursor: null, source: 'forge', readOnly: false, stale: false,
    fetchedAt: null, truncated: false, artifactUrl: null, sync: null, ...over,
  };
}

const repoItems = [
  todo({ id: 't4', text: 'Short workout', source: 'automation', createdAt: '2026-11-20', doneCount: 3 }),
  todo({ id: 't3', text: 'Clean garage', status: 'scheduled', source: 'automation', scheduledDate: '2026-12-10', start: '18:00', end: '19:30' }),
  todo({ id: 't1', text: 'Scrap the car', source: 'automation', once: true, stale: true }),
];

/** The list the server holds per status, so every reload after a change agrees. */
function serverLists(open: Todo[], done: Todo[] = [], dropped: Todo[] = []) {
  const lists = { open, done, dropped };
  mockApi.list.mockImplementation(async (p) => page(lists[(p?.status ?? 'open') as keyof typeof lists]));
  return lists;
}

const todayIso = () => new Date().toISOString();

describe('TodosWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetPendingTodos();
  });

  test('AC-121 any user sees their own list with an add box, chips, tick and clear', async () => {
    serverLists([todo()]);
    render(<TodosWidget />);
    expect(await screen.findByText('Call the dentist')).toBeInTheDocument();
    expect(mockApi.list).toHaveBeenCalledWith({ status: 'open', limit: 100 });
    expect(mockApi.list).toHaveBeenCalledWith({ status: 'done', limit: 50 });
    expect(screen.getByTestId('todos-count')).toHaveTextContent('1 to do');
    expect(screen.getByLabelText('New to-do')).toBeInTheDocument();
    expect(screen.getByLabelText('Done: Call the dentist')).toBeInTheDocument();
    expect(screen.getByLabelText('Clear: Call the dentist')).toBeInTheDocument();
    for (const name of ['Today', 'All open', 'Booked', 'Done', 'Cleared']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: /^Today/ })).toHaveAttribute('aria-pressed', 'true');
  });

  test('Fix 33 a new item is one-time unless Repeats is ticked', async () => {
    const lists = serverLists([]);
    render(<TodosWidget />);
    await screen.findByText('Nothing for today');
    mockApi.add.mockImplementation(async (text, once) => {
      const t = todo({ id: text, text, once });
      lists.open = [t, ...lists.open];
      return t;
    });
    const box = screen.getByLabelText('New to-do');
    fireEvent.change(box, { target: { value: '  Buy milk  ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(mockApi.add).toHaveBeenCalledWith('Buy milk', true));
    expect(await screen.findByText('Buy milk')).toBeInTheDocument();
    await waitFor(() => expect(box).toHaveValue(''));

    fireEvent.click(screen.getByLabelText(/Repeats/));
    fireEvent.change(box, { target: { value: 'Workout' } });
    fireEvent.click(screen.getByLabelText('Add to-do'));
    await waitFor(() => expect(mockApi.add).toHaveBeenCalledWith('Workout', false));
    // The switch goes back off after an add.
    await waitFor(() => expect(screen.getByLabelText(/Repeats/)).not.toBeChecked());
  });

  test('Fix 33 ticking a one-time item keeps it ticked in Today; clicking again unticks it', async () => {
    const item = todo({ id: '5', text: 'Renew passport', once: true });
    const lists = serverLists([item]);
    mockApi.done.mockImplementation(async () => {
      const closed = { ...item, status: 'done' as const, doneAt: todayIso(), doneCount: 1 };
      lists.open = [];
      lists.done = [closed];
      return closed;
    });
    mockApi.undone.mockImplementation(async () => {
      lists.open = [item];
      lists.done = [];
      return item;
    });
    render(<TodosWidget />);
    fireEvent.click(await screen.findByLabelText('Done: Renew passport'));
    const box = await screen.findByLabelText('Untick: Renew passport');
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Done: Renew passport');

    fireEvent.click(box);
    await waitFor(() => expect(mockApi.undone).toHaveBeenCalledWith('5'));
    expect(await screen.findByLabelText('Done: Renew passport')).toHaveAttribute('aria-checked', 'false');
    expect(mockApi.done).toHaveBeenCalledTimes(1);
  });

  test('Fix 33 a repeating item ticked today: clicking again takes the tick back, never counts twice', async () => {
    const lists = serverLists([todo({ id: '9', text: 'Workout', doneAt: todayIso(), doneCount: 2 })]);
    mockApi.undone.mockImplementation(async () => {
      const back = todo({ id: '9', text: 'Workout', doneAt: '2026-12-01', doneCount: 1 });
      lists.open = [back];
      return back;
    });
    render(<TodosWidget />);
    const box = await screen.findByLabelText('Untick: Workout');
    expect(box).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('×2', { exact: false })).toBeInTheDocument();
    fireEvent.click(box);
    await waitFor(() => expect(mockApi.undone).toHaveBeenCalledWith('9'));
    expect(await screen.findByLabelText('Done: Workout')).toBeInTheDocument();
    expect(mockApi.done).not.toHaveBeenCalled();
  });

  test('Fix 33 the Undo bar takes back a tick', async () => {
    const item = todo({ id: '9', text: 'Workout' });
    const lists = serverLists([item]);
    mockApi.done.mockImplementation(async () => {
      const ticked = { ...item, doneAt: todayIso(), doneCount: 1 };
      lists.open = [ticked];
      return ticked;
    });
    mockApi.undone.mockImplementation(async () => {
      lists.open = [item];
      return item;
    });
    render(<TodosWidget />);
    fireEvent.click(await screen.findByLabelText('Done: Workout'));
    const bar = await screen.findByRole('status');
    fireEvent.click(within(bar).getByRole('button', { name: /Undo/ }));
    await waitFor(() => expect(mockApi.undone).toHaveBeenCalledWith('9'));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  test('Fix 33 chips: Today hides items booked for a later day; Booked lists them by day', async () => {
    serverLists(repoItems.map((t) => (t.id === 't3' ? { ...t, scheduledDate: '2099-01-05' } : t)));
    render(<TodosWidget />);
    await screen.findByText('Short workout');
    expect(screen.queryByText('Clean garage')).toBeNull();
    expect(screen.getByRole('button', { name: /^Today 2/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Booked/ }));
    expect(await screen.findByText('Clean garage')).toBeInTheDocument();
    expect(screen.queryByText('Short workout')).toBeNull();
    expect(screen.getByText(/Jan 5 6:00 pm/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^All open/ }));
    expect(await screen.findByText('Short workout')).toBeInTheDocument();
    expect(screen.getByText('Clean garage')).toBeInTheDocument();
  });

  test('AC-119 an unreachable repo: the last known list is marked stale and a refused change says why', async () => {
    mockApi.list.mockResolvedValue(page(repoItems, { source: 'automation', stale: true }));
    render(<TodosWidget />);
    await screen.findByText('Short workout');
    expect(screen.getByText('(not updated)')).toBeInTheDocument();
    expect(screen.getAllByText('stale')).toHaveLength(1);

    mockApi.done.mockRejectedValue(new BadGatewayError('Could not save the change to the automation repo. Nothing was changed; try again.'));
    fireEvent.click(screen.getByLabelText('Done: Short workout'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was changed');
    expect(screen.getByText('Short workout')).toBeInTheDocument();
  });

  test('Item 20: "may have gone through" keeps the message and re-reads the list', async () => {
    mockApi.list.mockResolvedValue(page(repoItems, { source: 'automation' }));
    render(<TodosWidget />);
    await screen.findByText(/×3/);
    mockApi.done.mockRejectedValueOnce(
      new BadGatewayError('The change may have gone through. Check the list before trying again.'),
    );
    const reused = { ...repoItems[0]!, doneCount: 4, doneAt: todayIso() };
    const calls = mockApi.list.mock.calls.length;
    mockApi.list.mockResolvedValue(page([reused, ...repoItems.slice(1)], { source: 'automation' }));
    fireEvent.click(screen.getByLabelText('Done: Short workout'));
    expect(await screen.findByText(/×4/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('may have gone through');
    expect(mockApi.list.mock.calls.length).toBeGreaterThan(calls);
  });

  test('a refused change that is not a 502 does not re-read the list', async () => {
    mockApi.list.mockResolvedValue(page(repoItems, { source: 'automation' }));
    render(<TodosWidget />);
    await screen.findByText('Scrap the car');
    const calls = mockApi.list.mock.calls.length;
    mockApi.done.mockRejectedValueOnce(new ConflictError('This to-do is already done'));
    fireEvent.click(screen.getByLabelText('Done: Scrap the car'));
    expect(await screen.findByRole('alert')).toHaveTextContent('already done');
    expect(mockApi.list.mock.calls.length).toBe(calls);
  });

  test('AC-117 a read-only owner list has no add box or tick buttons', async () => {
    mockApi.list.mockResolvedValue(page(repoItems, { source: 'automation', readOnly: true }));
    render(<TodosWidget />);
    await screen.findByText('Short workout');
    expect(screen.queryByLabelText('New to-do')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Done:/)).not.toBeInTheDocument();
    expect(screen.getByText(/Read-only here/)).toBeInTheDocument();
  });

  test('AC-116 a duplicate shows the server message and keeps the text', async () => {
    serverLists([todo()]);
    render(<TodosWidget />);
    await screen.findByText('Call the dentist');
    mockApi.add.mockRejectedValue(new ConflictError('That is already on the list (t1)'));
    const box = screen.getByLabelText('New to-do');
    fireEvent.change(box, { target: { value: 'call the dentist' } });
    fireEvent.click(screen.getByLabelText('Add to-do'));
    expect(await screen.findByRole('alert')).toHaveTextContent('already on the list');
    expect(box).toHaveValue('call the dentist');
  });

  test('a load failure shows its message; the list link is http(s) only', async () => {
    mockApi.list.mockRejectedValue(new BadGatewayError('GitHub unreachable'));
    const { unmount } = render(<TodosWidget />);
    expect(await screen.findByText('GitHub unreachable')).toBeInTheDocument();
    unmount();

    mockApi.list.mockResolvedValue(page(repoItems, { artifactUrl: 'javascript:alert(1)' }));
    const second = render(<TodosWidget />);
    await second.findByText('Short workout');
    expect(within(second.container).queryByRole('link')).not.toBeInTheDocument();
    second.unmount();

    mockApi.list.mockResolvedValue(page(repoItems, { artifactUrl: 'https://claude.ai/artifact/abc' }));
    render(<TodosWidget />);
    const link = await screen.findByRole('link', { name: /Open list/ });
    expect(link).toHaveAttribute('href', 'https://claude.ai/artifact/abc');
  });

  test('refresh button reloads', async () => {
    serverLists([]);
    render(<TodosWidget />);
    expect(await screen.findByText('Nothing for today')).toBeInTheDocument();
    const calls = mockApi.list.mock.calls.length;
    fireEvent.click(screen.getByLabelText('Refresh to-dos'));
    await waitFor(() => expect(mockApi.list.mock.calls.length).toBeGreaterThan(calls));
  });

  test('Fix 2 a cleared item can be undone from the bar, same id back on the list', async () => {
    const item = todo({ id: '7', text: 'Fix the gate' });
    const lists = serverLists([item]);
    mockApi.drop.mockImplementation(async () => {
      const gone = { ...item, status: 'dropped' as const };
      lists.open = [];
      lists.dropped = [gone];
      return gone;
    });
    mockApi.restore.mockImplementation(async () => {
      lists.open = [item];
      lists.dropped = [];
      return item;
    });
    render(<TodosWidget />);
    fireEvent.click(await screen.findByLabelText('Clear: Fix the gate'));
    const bar = await screen.findByRole('status');
    expect(bar.textContent).toContain('Cleared: Fix the gate');
    await waitFor(() => expect(screen.queryByLabelText('Clear: Fix the gate')).toBeNull());
    fireEvent.click(within(bar).getByRole('button', { name: /Undo/ }));
    await waitFor(() => expect(mockApi.restore).toHaveBeenCalledWith('7'));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(await screen.findByLabelText('Clear: Fix the gate')).toBeTruthy();
  });

  test('Fix 33 the Cleared chip lists cleared items with Restore; Done lists closed ones', async () => {
    const lists = serverLists(
      [],
      [todo({ id: '4', text: 'Passport', status: 'done', once: true, doneAt: '2026-12-05' })],
      [todo({ id: '3', text: 'Old idea', status: 'dropped', updatedAt: '2026-12-07T10:00:00Z' })],
    );
    mockApi.restore.mockImplementation(async () => {
      lists.dropped = [];
      lists.open = [todo({ id: '3', text: 'Old idea' })];
      return lists.open[0]!;
    });
    render(<TodosWidget />);
    await screen.findByText('Nothing for today');
    fireEvent.click(screen.getByRole('button', { name: /^Done/ }));
    expect(await screen.findByText('Passport')).toBeInTheDocument();
    expect(screen.getByLabelText('Put back: Passport')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Cleared/ }));
    const list = await screen.findByRole('list', { name: 'To-dos: cleared' });
    expect(within(list).getByText('Old idea')).toBeInTheDocument();
    expect(mockApi.list).toHaveBeenCalledWith({ status: 'dropped', limit: 50 });
    fireEvent.click(within(list).getByLabelText('Restore: Old idea'));
    await waitFor(() => expect(mockApi.restore).toHaveBeenCalledWith('3'));
    expect(await screen.findByText('Nothing cleared in the last 30 days')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Today/ }));
    expect(await screen.findByLabelText('Clear: Old idea')).toBeTruthy();
  });
  // ─── Fix list 34: changes show at once and save behind ───

  /** A promise the test settles by hand. */
  function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  test('Fix 34 a tick shows before the save comes back, with a saving dot', async () => {
    const lists = serverLists([todo()]);
    render(<TodosWidget />);
    await screen.findByText('Call the dentist');
    const save = deferred<Todo>();
    mockApi.done.mockReturnValueOnce(save.promise);
    fireEvent.click(screen.getByLabelText('Done: Call the dentist'));
    // At once: ticked, and marked as saving. Nothing has come back yet.
    expect(screen.getByLabelText('Untick: Call the dentist')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('Saving: Call the dentist')).toBeInTheDocument();
    const ticked = todo({ doneAt: todayIso(), doneCount: 1 });
    lists.open = [ticked];
    save.resolve(ticked);
    await waitFor(() => expect(screen.queryByLabelText('Saving: Call the dentist')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Untick: Call the dentist')).toHaveAttribute('aria-checked', 'true');
  });

  test('Fix 34 a failed save puts the item back and offers Retry', async () => {
    serverLists([todo()]);
    render(<TodosWidget />);
    await screen.findByText('Call the dentist');
    mockApi.done.mockRejectedValueOnce(new BadGatewayError('GitHub could not be reached'));
    fireEvent.click(screen.getByLabelText('Done: Call the dentist'));
    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub could not be reached');
    expect(screen.getByLabelText('Done: Call the dentist')).toHaveAttribute('aria-checked', 'false');
    mockApi.done.mockResolvedValueOnce(todo({ doneAt: todayIso(), doneCount: 1 }));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByLabelText('Untick: Call the dentist')).toBeInTheDocument();
    await waitFor(() => expect(mockApi.done).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  test('Fix 34 a refused change (409) offers no Retry', async () => {
    serverLists([todo()]);
    render(<TodosWidget />);
    await screen.findByText('Call the dentist');
    mockApi.drop.mockRejectedValueOnce(new ConflictError('This to-do is already cleared'));
    fireEvent.click(screen.getByLabelText('Clear: Call the dentist'));
    expect(await screen.findByRole('alert')).toHaveTextContent('already cleared');
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.getByText('Call the dentist')).toBeInTheDocument();
  });

  test('Fix 34 tick then untick quickly: two saves, in the order made', async () => {
    serverLists([todo()]);
    render(<TodosWidget />);
    await screen.findByText('Call the dentist');
    const first = deferred<Todo>();
    mockApi.done.mockReturnValueOnce(first.promise);
    mockApi.undone.mockResolvedValueOnce(todo());
    fireEvent.click(screen.getByLabelText('Done: Call the dentist'));
    fireEvent.click(screen.getByLabelText('Untick: Call the dentist'));
    // Shown unticked at once; the untick waits for the tick's save.
    expect(screen.getByLabelText('Done: Call the dentist')).toHaveAttribute('aria-checked', 'false');
    expect(mockApi.undone).not.toHaveBeenCalled();
    first.resolve(todo({ doneAt: todayIso(), doneCount: 1 }));
    await waitFor(() => expect(mockApi.undone).toHaveBeenCalledWith('1'));
    await waitFor(() => expect(screen.queryByLabelText('Saving: Call the dentist')).not.toBeInTheDocument());
    // The tick's answer never flashed over the untick.
    expect(screen.getByLabelText('Done: Call the dentist')).toHaveAttribute('aria-checked', 'false');
  });

  test('Fix 34 a new item shows at once and can be ticked once it is saved', async () => {
    const lists = serverLists([]);
    render(<TodosWidget />);
    await screen.findByText('Nothing for today');
    const save = deferred<Todo>();
    mockApi.add.mockReturnValueOnce(save.promise);
    const box = screen.getByLabelText('New to-do');
    fireEvent.change(box, { target: { value: 'Buy milk' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText('Buy milk')).toBeInTheDocument();
    expect(screen.getByLabelText('Done: Buy milk')).toBeDisabled();
    const saved = todo({ id: '9', text: 'Buy milk', once: true });
    lists.open = [saved];
    save.resolve(saved);
    await waitFor(() => expect(screen.getByLabelText('Done: Buy milk')).toBeEnabled());
    expect(screen.getAllByText('Buy milk')).toHaveLength(1);
  });
  test('Fix 41 ten fast ticks and clears never reappear, even when a re-read answers late', async () => {
    const items = Array.from({ length: 10 }, (_, i) => todo({ id: String(i + 1), text: `Chore ${i + 1}` }));
    const lists = serverLists([...items]);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // A re-read sees the server as it was when asked, and answers 60 ms later: saves that
    // finish meanwhile are not in it (the order that used to flash items back).
    mockApi.list.mockImplementation(async (p) => {
      const key = (p?.status ?? 'open') as keyof typeof lists;
      const snapshot = lists[key].map((x) => ({ ...x }));
      await sleep(60);
      return page(snapshot);
    });
    mockApi.drop.mockImplementation(async (id) => {
      await sleep(30);
      const t = lists.open.find((x) => x.id === id)!;
      const gone = { ...t, status: 'dropped' as const };
      lists.open = lists.open.filter((x) => x.id !== id);
      lists.dropped = [gone, ...lists.dropped];
      return gone;
    });
    mockApi.done.mockImplementation(async (id) => {
      await sleep(30);
      const t = lists.open.find((x) => x.id === id)!;
      const ticked = { ...t, doneAt: todayIso(), doneCount: t.doneCount + 1 };
      lists.open = lists.open.map((x) => (x.id === id ? ticked : x));
      return ticked;
    });
    render(<TodosWidget />);
    await screen.findByText('Chore 10');

    const seen: string[] = [];
    const watch = setInterval(() => {
      for (let i = 1; i <= 5; i++) {
        if (mockApi.drop.mock.calls.some((c) => c[0] === String(i)) && screen.queryByLabelText(`Clear: Chore ${i}`)) {
          seen.push(`Chore ${i}`);
        }
      }
      for (let i = 6; i <= 10; i++) {
        if (screen.queryByLabelText(`Done: Chore ${i}`)?.getAttribute('aria-checked') === 'false' &&
            mockApi.done.mock.calls.some((c) => c[0] === String(i))) seen.push(`unticked ${i}`);
      }
    }, 5);
    for (let i = 1; i <= 5; i++) {
      fireEvent.click(screen.getByLabelText(`Clear: Chore ${i}`));
      await act(() => sleep(8));
      fireEvent.click(screen.getByLabelText(`Done: Chore ${i + 5}`));
      await act(() => sleep(8));
    }
    await act(() => sleep(400));
    clearInterval(watch);

    expect(mockApi.drop).toHaveBeenCalledTimes(5);
    expect(mockApi.done).toHaveBeenCalledTimes(5);
    expect(seen).toEqual([]);
    for (let i = 1; i <= 5; i++) expect(screen.queryByLabelText(`Clear: Chore ${i}`)).not.toBeInTheDocument();
    for (let i = 6; i <= 10; i++) {
      expect(screen.getByLabelText(`Untick: Chore ${i}`)).toHaveAttribute('aria-checked', 'true');
    }
  });
  test('Fix 41 the owner list says when it last synced and what is waiting', async () => {
    const owner = (sync: TodoPage['sync']) => page(repoItems, { source: 'automation', sync });
    mockApi.list.mockResolvedValue(owner({ state: 'synced', syncedAt: new Date(Date.now() - 120_000).toISOString(), pending: 0, error: null }));
    const { unmount } = render(<TodosWidget />);
    expect(await screen.findByTestId('todos-sync')).toHaveTextContent('Synced with the automation repo 2 minutes ago');
    unmount();

    mockApi.list.mockResolvedValue(owner({ state: 'offline', syncedAt: null, pending: 3, error: 'Could not reach the automation repo.' }));
    const second = render(<TodosWidget />);
    const note = await screen.findByTestId('todos-sync');
    expect(note).toHaveTextContent('Saved in Forge. 3 changes will sync when the automation repo is reachable');
    expect(note).toHaveAttribute('title', 'Could not reach the automation repo.');
    second.unmount();

    mockApi.list.mockResolvedValue(owner({ state: 'pending', syncedAt: null, pending: 1, error: null }));
    const third = render(<TodosWidget />);
    expect(await screen.findByTestId('todos-sync')).toHaveTextContent('Saved. Sending 1 change to the automation repo');
    third.unmount();

    // Everyone else's list, and a read-only owner list, have no note.
    mockApi.list.mockResolvedValue(page([todo()]));
    const plain = render(<TodosWidget />);
    await screen.findByText('Call the dentist');
    expect(screen.queryByTestId('todos-sync')).not.toBeInTheDocument();
    plain.unmount();
    mockApi.list.mockResolvedValue(owner({ state: 'off', syncedAt: null, pending: 0, error: null }));
    render(<TodosWidget />);
    await screen.findByText('Short workout');
    expect(screen.queryByTestId('todos-sync')).not.toBeInTheDocument();
  });
});
