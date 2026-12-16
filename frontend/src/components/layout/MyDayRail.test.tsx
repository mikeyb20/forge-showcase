import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { BadGatewayError } from '@forge/sdk';
import type { EventInstance, Todo, TodoPage } from '@forge/sdk';

const { instances, list, add, done } = vi.hoisted(() => ({
  instances: vi.fn(),
  list: vi.fn(),
  add: vi.fn(),
  done: vi.fn(),
}));
vi.mock('@forge/sdk', async (orig) => {
  const real = await orig<typeof import('@forge/sdk')>();
  return {
    ...real,
    eventsApi: { ...real.eventsApi, instances },
    todosApi: { ...real.todosApi, list, add, done, drop: vi.fn(), undone: vi.fn(), schedule: vi.fn(), unschedule: vi.fn() },
  };
});
// The real editor needs reminders and a form; a stub that saves at once is enough here.
vi.mock('../calendar/EventEditor.tsx', () => ({
  EventEditor: ({ onSaved }: { onSaved: (e: null) => void }) => (
    <button type="button" onClick={() => onSaved(null)}>Save stub event</button>
  ),
}));

import { MyDayRail } from './MyDayRail.tsx';
import { resetPendingTodos } from '../todos/useTodos.ts';
import { MY_DAY_COLLAPSED_KEY, myDayWindow, todoAgeDays } from './myDay.ts';
import { TodosWidget } from '../dashboard/TodosWidget.tsx';
import { CalendarWidget } from '../dashboard/CalendarWidget.tsx';
import { CalendarView } from '../calendar/CalendarView.tsx';
import { notifyDataChanged } from '../../state/dataChanges.ts';

// ── A tiny fake server: each user has their own events and to-dos (AC-124). ──
type Db = { events: EventInstance[]; todos: Todo[] };
let signedIn = 'alice';
const db: Record<string, Db> = {};

function at(dayOffset: number, hour: number): string {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayOffset, hour).toISOString();
}
function ev(title: string, dayOffset: number, hour: number, id: number): EventInstance {
  return { eventId: id, startUtc: at(dayOffset, hour), endUtc: at(dayOffset, hour + 1), title, description: '', allDay: false, rrule: null };
}
function todo(id: string, text: string, extra: Partial<Todo> = {}): Todo {
  return {
    id, text, status: 'open', once: false, createdAt: new Date().toISOString(), updatedAt: null,
    doneAt: null, doneCount: 0, stale: false, source: 'forge', ...extra,
  };
}
function page(items: Todo[]): TodoPage {
  return { items, hasMore: false, nextCursor: null, source: 'forge', readOnly: false, stale: false, fetchedAt: null, truncated: false, artifactUrl: null, sync: null };
}

function setWidth(wide: boolean) {
  window.matchMedia = vi.fn().mockImplementation((q: string) => ({
    matches: q === '(min-width: 1536px)' ? wide : false,
    media: q,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

beforeEach(() => {
  resetPendingTodos();
  localStorage.clear();
  signedIn = 'alice';
  db.alice = {
    events: [ev('Dentist', 0, 9, 1), ev('Hockey practice', 1, 18, 2), ev('Too far', 3, 9, 3)],
    todos: [todo('a1', 'Renew plates', { stale: true, updatedAt: new Date(Date.now() - 6 * 86_400_000).toISOString() }), todo('a2', 'Order printer ink')],
  };
  db.bob = { events: [ev('Bob lunch', 0, 12, 9)], todos: [todo('b1', 'Bob secret task')] };
  instances.mockReset().mockImplementation(async ({ from, to }: { from: string; to: string }) => ({
    instances: db[signedIn]!.events.filter((e) => e.startUtc >= from && e.startUtc < to),
    truncated: false,
  }));
  list.mockReset().mockImplementation(async () => page(db[signedIn]!.todos.filter((t) => t.status === 'open')));
  add.mockReset().mockImplementation(async (text: string) => {
    const t = todo(`n${db[signedIn]!.todos.length}`, text);
    db[signedIn]!.todos.unshift(t);
    return t;
  });
  done.mockReset().mockImplementation(async (id: string) => {
    const t = db[signedIn]!.todos.find((x) => x.id === id)!;
    t.status = 'done';
    return t;
  });
  setWidth(true);
});
afterEach(() => vi.useRealTimers());

function renderRail(extra?: React.ReactNode) {
  return render(<MemoryRouter><div style={{ display: 'flex' }}><MyDayRail />{extra}</div></MemoryRouter>);
}

describe('My day column (F-28)', () => {
  test('AC-123: at 1536 px it shows today and tomorrow from my calendar, then my open to-dos with an add box', async () => {
    renderRail();
    const rail = screen.getByRole('complementary', { name: 'My day' });
    expect(rail.className).toContain('w-72'); // 18 rem
    const agenda = within(rail).getByRole('region', { name: 'Agenda' });
    await within(agenda).findByText('Dentist');
    expect(within(agenda).getByText('Hockey practice')).toBeInTheDocument();
    expect(within(agenda).queryByText('Too far')).toBeNull();
    expect(within(agenda).getByText('Today')).toBeInTheDocument();
    expect(within(agenda).getByText('Tomorrow')).toBeInTheDocument();
    const todos = within(rail).getByRole('region', { name: 'To-dos' });
    expect(await within(todos).findByText('Renew plates')).toBeInTheDocument();
    expect(within(todos).getByText('stale')).toBeInTheDocument();
    expect(within(todos).getByLabelText('New to-do')).toBeInTheDocument();
    // Fix 33: the same chips as the widget, opening on Today.
    expect(within(todos).getByRole('button', { name: /^Today/ })).toHaveAttribute('aria-pressed', 'true');
    // Agenda precedes to-dos.
    expect(agenda.compareDocumentPosition(todos) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('NF-18: shown, it makes at most 2 requests', async () => {
    renderRail();
    await screen.findByText('Renew plates');
    expect(instances.mock.calls.length + list.mock.calls.length).toBe(2);
    const w = myDayWindow(new Date());
    expect(instances).toHaveBeenCalledWith({ from: w.from, to: w.to, limit: 100 });
  });

  test('AC-124: a second user sees none of the first user\'s events or to-dos', async () => {
    const first = renderRail();
    await screen.findByText('Dentist');
    first.unmount();
    signedIn = 'bob';
    renderRail();
    expect(await screen.findByText('Bob lunch')).toBeInTheDocument();
    expect(await screen.findByText('Bob secret task')).toBeInTheDocument();
    for (const t of ['Dentist', 'Hockey practice', 'Renew plates', 'Order printer ink']) {
      expect(screen.queryByText(t)).toBeNull();
    }
  });

  test('AC-125: the arrow folds it to a thin strip, remembered on this device', async () => {
    const first = renderRail();
    await screen.findByText('Dentist');
    fireEvent.click(screen.getByRole('button', { name: 'Fold My day' }));
    expect(screen.getByRole('complementary', { name: 'My day' }).className).toContain('w-8');
    expect(screen.queryByText('Dentist')).toBeNull();
    expect(localStorage.getItem(MY_DAY_COLLAPSED_KEY)).toBe('true');
    first.unmount();
    instances.mockClear();
    list.mockClear();
    renderRail();
    expect(screen.getByRole('button', { name: 'Open My day' })).toBeInTheDocument();
    expect(instances).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open My day' }));
    expect(await screen.findByText('Dentist')).toBeInTheDocument();
    expect(localStorage.getItem(MY_DAY_COLLAPSED_KEY)).toBe('false');
  });

  test('AC-126 / NF-18: below 1536 px nothing renders and nothing is fetched', () => {
    setWidth(false);
    const { container } = renderRail();
    expect(container.querySelector('aside')).toBeNull();
    expect(instances).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  test('AC-127: ticking a to-do in the column updates the dashboard to-do widget without a reload', async () => {
    renderRail(<section aria-label="widget"><TodosWidget /></section>);
    const widget = screen.getByRole('region', { name: 'widget' });
    await within(widget).findByText('Order printer ink');
    const rail = screen.getByRole('complementary', { name: 'My day' });
    await within(rail).findByText('Order printer ink');
    fireEvent.click(within(rail).getByLabelText('Done: Order printer ink'));
    await waitFor(() => expect(within(widget).queryByText('Order printer ink')).toBeNull());
    expect(within(rail).queryByText('Order printer ink')).toBeNull();
  });

  test('AC-127: adding a to-do in the dashboard widget shows in the column', async () => {
    renderRail(<section aria-label="widget"><TodosWidget /></section>);
    const widget = screen.getByRole('region', { name: 'widget' });
    await within(widget).findByText('Renew plates');
    fireEvent.change(within(widget).getByLabelText('New to-do'), { target: { value: 'Call the plumber' } });
    fireEvent.click(within(widget).getByLabelText('Add to-do'));
    const rail = screen.getByRole('complementary', { name: 'My day' });
    // Fix list 34: it shows at once as a stand-in, then as the saved item (a new row).
    await waitFor(() => expect(within(rail).getByText('Call the plumber')).toBeInTheDocument());
    await waitFor(() => expect(add).toHaveBeenCalled());
    await waitFor(() => expect(within(rail).getAllByText('Call the plumber')).toHaveLength(1));
  });

  test('AC-127: an event added in the column shows in the calendar widget without a reload', async () => {
    renderRail(<section aria-label="cal"><CalendarWidget /></section>);
    await screen.findByText('Dentist');
    const before = instances.mock.calls.length;
    db.alice!.events.push(ev('Vet', 0, 15, 7));
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save stub event' }));
    });
    // Both the column and the widget reload their events.
    await waitFor(() => expect(instances.mock.calls.length).toBeGreaterThanOrEqual(before + 2));
    const rail = screen.getByRole('complementary', { name: 'My day' });
    expect(await within(rail).findByText('Vet')).toBeInTheDocument();
  });
});

describe('shared change keys (AC-127)', () => {
  test('AC-127: the Calendar page reloads when an event changes elsewhere', async () => {
    render(<MemoryRouter><CalendarView /></MemoryRouter>);
    await waitFor(() => expect(instances).toHaveBeenCalledTimes(1));
    act(() => notifyDataChanged('events'));
    await waitFor(() => expect(instances).toHaveBeenCalledTimes(2));
  });
});

describe('My day helpers', () => {
  test('Item 20: a 502 that may have gone through re-reads the list and keeps the message', async () => {
    renderRail();
    const rail = screen.getByRole('complementary', { name: 'My day' });
    await within(rail).findByText('Order printer ink');
    // The change landed although the push timed out.
    done.mockImplementationOnce(async (id: string) => {
      db.alice!.todos.find((x) => x.id === id)!.status = 'done';
      throw new BadGatewayError('The change may have gone through. Check the list before trying again.');
    });
    fireEvent.click(within(rail).getByLabelText('Done: Order printer ink'));
    await waitFor(() => expect(within(rail).queryByText('Order printer ink')).toBeNull());
    expect(within(rail).getByRole('alert')).toHaveTextContent('may have gone through');
  });

  test('the window is local midnight today to midnight after tomorrow', () => {
    const now = new Date(2026, 11, 8, 15, 30);
    const w = myDayWindow(now);
    expect(w.from).toBe(new Date(2026, 11, 8).toISOString());
    expect(w.to).toBe(new Date(2026, 11, 10).toISOString());
  });
  test('age in whole days from the last change', () => {
    const now = new Date(2026, 11, 8, 12);
    expect(todoAgeDays({ createdAt: new Date(2026, 11, 2, 11).toISOString(), updatedAt: null }, now)).toBe(6);
    expect(todoAgeDays({ createdAt: '2026-11-01', updatedAt: new Date(2026, 11, 7, 12).toISOString() }, now)).toBe(1);
  });
});
