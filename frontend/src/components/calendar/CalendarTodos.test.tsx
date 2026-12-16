import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Todo, TodoPage } from '@forge/sdk';

const { instances, list, schedule, unschedule, done } = vi.hoisted(() => ({
  instances: vi.fn(async () => ({ instances: [], truncated: false })),
  list: vi.fn(),
  schedule: vi.fn(),
  unschedule: vi.fn(),
  done: vi.fn(),
}));
vi.mock('@forge/sdk', async (importOriginal) => {
  const real = await importOriginal<typeof import('@forge/sdk')>();
  return {
    ...real,
    eventsApi: { ...real.eventsApi, instances },
    todosApi: { ...real.todosApi, list, schedule, unschedule, done, undone: vi.fn(), add: vi.fn(), drop: vi.fn(), restore: vi.fn() },
  };
});

import { CalendarView } from './CalendarView.tsx';
import { UNBOOKED_DROP_ID, dayDropId, todoDropAction } from '../todos/todoSlots.ts';
import { resetPendingTodos } from '../todos/useTodos.ts';

function key(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
const today = key(new Date());

function todo(id: string, text: string, over: Partial<Todo> = {}): Todo {
  return {
    id, text, status: 'open', once: true, createdAt: '2026-12-01', updatedAt: null,
    doneAt: null, doneCount: 0, stale: false, source: 'automation', ...over,
  };
}
function page(items: Todo[]): TodoPage {
  return { items, hasMore: false, nextCursor: null, source: 'automation', readOnly: false, stale: false, fetchedAt: null, truncated: false, artifactUrl: null, sync: null };
}

let open: Todo[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  resetPendingTodos();
  open = [
    todo('t8', 'Clean garage'),
    todo('t9', 'Install winch', { status: 'scheduled', scheduledDate: today, start: '19:00', end: '20:00' }),
  ];
  list.mockImplementation(async (p?: { status?: string }) => page(p?.status && p.status !== 'open' ? [] : open));
  schedule.mockImplementation(async (id: string, slot: { date: string; start: string; end: string }) => {
    const t = { ...open.find((x) => x.id === id)!, status: 'scheduled' as const, scheduledDate: slot.date, start: slot.start, end: slot.end };
    open = open.map((x) => (x.id === id ? t : x));
    return t;
  });
  unschedule.mockImplementation(async (id: string) => {
    const t: Todo = { ...open.find((x) => x.id === id)!, status: 'open' };
    delete t.scheduledDate;
    delete t.start;
    delete t.end;
    open = open.map((x) => (x.id === id ? t : x));
    return t;
  });
});

function renderPage() {
  return render(<MemoryRouter><CalendarView /></MemoryRouter>);
}

describe('Calendar page to-dos (fix list 33)', () => {
  test('unbooked to-dos sit beside the month; booked ones are chips on their day', async () => {
    renderPage();
    const side = await screen.findByRole('region', { name: 'Unbooked to-dos' });
    expect(await within(side).findByText('Clean garage')).toBeInTheDocument();
    expect(within(side).queryByText('Install winch')).toBeNull();
    expect(await screen.findByRole('button', { name: /Booked to-do: Install winch, Today 7:00 pm/ })).toBeInTheDocument();
  });

  test('tapping an unbooked to-do opens the time box at 7–8 pm today and books it', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Book: Clean garage' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Day')).toHaveValue(today);
    expect(within(dialog).getByLabelText('From')).toHaveValue('19:00');
    expect(within(dialog).getByLabelText('To')).toHaveValue('20:00');
    fireEvent.change(within(dialog).getByLabelText('From'), { target: { value: '18:30' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(schedule).toHaveBeenCalledWith('t8', { date: today, start: '18:30', end: '20:00' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByRole('button', { name: /Booked to-do: Clean garage/ })).toBeInTheDocument();
  });

  test('a booked chip opens Move / Unbook / Done; Unbook puts it back on the side list', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /Booked to-do: Install winch/ }));
    const dialog = await screen.findByRole('dialog');
    // Nothing changed yet: Move is off until the day or time changes.
    expect(within(dialog).getByRole('button', { name: 'Move' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Done' })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unbook' }));
    await waitFor(() => expect(unschedule).toHaveBeenCalledWith('t9'));
    const side = screen.getByRole('region', { name: 'Unbooked to-dos' });
    expect(await within(side).findByText('Install winch')).toBeInTheDocument();
  });

  test('E8: a day that has passed is refused by the server and the message shows', async () => {
    const { BadRequestError } = await import('@forge/sdk');
    schedule.mockRejectedValueOnce(new BadRequestError(400, 'That day has passed'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Book: Clean garage' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Day'), { target: { value: '2020-01-01' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Book' }));
    await waitFor(() => expect(schedule).toHaveBeenCalledWith('t8', { date: '2020-01-01', start: '19:00', end: '20:00' }));
    expect(await screen.findByText('That day has passed')).toBeInTheDocument();
    // Back on the unbooked list, not left as a booked chip.
    const side = screen.getByRole('region', { name: 'Unbooked to-dos' });
    expect(await within(side).findByText('Clean garage')).toBeInTheDocument();
  });

  test('end before start is refused in the time box', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Book: Clean garage' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('To'), { target: { value: '18:00' } });
    expect(within(dialog).getByText('End must be after start')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Book' })).toBeDisabled();
  });

  test('a drop on a day books there; a booked one dropped on the list is unbooked', () => {
    const plain = todo('t1', 'A');
    const booked = todo('t2', 'B', { status: 'scheduled', scheduledDate: '2026-12-10', start: '19:00', end: '20:00' });
    expect(todoDropAction(plain, dayDropId('2026-12-11'))).toEqual({ kind: 'book', date: '2026-12-11' });
    expect(todoDropAction(booked, dayDropId('2026-12-12'))).toEqual({ kind: 'book', date: '2026-12-12' });
    expect(todoDropAction(booked, UNBOOKED_DROP_ID)).toEqual({ kind: 'unbook' });
    expect(todoDropAction(plain, UNBOOKED_DROP_ID)).toBeNull();
    expect(todoDropAction(plain, null)).toBeNull();
    expect(todoDropAction(plain, 'day:junk')).toBeNull();
  });
});

describe('To-dos strip (fix list 68)', () => {
  test('fix 68: with nothing to book it is one slim line, the how-to behind the ⓘ', async () => {
    open = [todo('t9', 'Install winch', { status: 'scheduled', scheduledDate: today, start: '19:00', end: '20:00' })];
    renderPage();
    const side = await screen.findByRole('region', { name: 'Unbooked to-dos' });
    expect(await within(side).findByText('To-dos to book (0)')).toBeInTheDocument();
    expect(within(side).queryByRole('list')).toBeNull();
    expect(within(side).queryByText(/Drag onto a day/)).toBeNull();
    const info = within(side).getByRole('button', { name: 'How to book to-dos' });
    expect(info).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(info);
    expect(within(side).getByText(/Drag onto a day/)).toBeInTheDocument();
  });

  test('fix 68: the count shows with the list when there are to-dos to book', async () => {
    renderPage();
    const side = await screen.findByRole('region', { name: 'Unbooked to-dos' });
    expect(await within(side).findByText('To-dos to book (1)')).toBeInTheDocument();
    expect(within(side).getByText('Clean garage')).toBeInTheDocument();
  });

  test('fix 68: a failed load says so instead of Loading forever', async () => {
    list.mockRejectedValue(new Error('Server is down'));
    renderPage();
    const side = await screen.findByRole('region', { name: 'Unbooked to-dos' });
    await waitFor(() => expect(within(side).queryByText('Loading…')).toBeNull());
  });
});

