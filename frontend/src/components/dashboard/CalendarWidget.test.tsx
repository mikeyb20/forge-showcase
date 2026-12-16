import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { deviceTimeZone, eventsApi, localTimeLabel } from '@forge/sdk';
import type { EventInstance, EventRecord } from '@forge/sdk';
import { CalendarWidget } from './CalendarWidget.tsx';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  eventsApi: {
    instances: vi.fn(),
    create: vi.fn(),
  },
}));

const mockApi = vi.mocked(eventsApi);

// Local wall-clock instants, so the test holds in any TZ.
const JUNE_15_NOON = new Date(2026, 5, 15, 12, 0, 0);
const START = new Date(2026, 5, 15, 9, 30).toISOString();
const END = new Date(2026, 5, 15, 10, 0).toISOString();

function inst(over: Partial<EventInstance> = {}): EventInstance {
  return {
    eventId: 42,
    startUtc: START,
    endUtc: END,
    title: 'Dentist',
    description: '',
    allDay: false,
    rrule: null,
    ...over,
  };
}

function CalendarRoute() {
  const { eventId } = useParams();
  return <p>calendar page for {eventId}</p>;
}

function renderWidget() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<CalendarWidget />} />
        <Route path="/calendar/:eventId?" element={<CalendarRoute />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function openDay15() {
  await waitFor(() => expect(mockApi.instances).toHaveBeenCalled());
  fireEvent.click(await screen.findByRole('button', { name: /^15$/ }));
}

describe('CalendarWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(JUNE_15_NOON);
    mockApi.instances.mockResolvedValue({ instances: [inst()], truncated: false });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('loads event instances for the visible grid weeks', async () => {
    renderWidget();
    await waitFor(() => expect(mockApi.instances).toHaveBeenCalledTimes(1));
    // June 2026 grid runs Sun May 31 .. Sat Jul 4 (local).
    expect(mockApi.instances).toHaveBeenCalledWith({
      from: new Date(2026, 4, 31, 0, 0, 0, 0).toISOString(),
      to: new Date(2026, 6, 4, 23, 59, 59, 999).toISOString(),
      limit: 500,
    });
  });

  test('lists the day’s events with times and opens one on /calendar', async () => {
    renderWidget();
    await openDay15();

    expect(screen.getByText('Dentist')).toBeInTheDocument();
    expect(
      screen.getByText(`${localTimeLabel(START)} - ${localTimeLabel(END)}`),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Dentist/ }));
    expect(await screen.findByText('calendar page for 42')).toBeInTheDocument();
  });

  test('shows all-day events as such', async () => {
    mockApi.instances.mockResolvedValue({
      instances: [inst({ title: 'Holiday', allDay: true })],
      truncated: false,
    });
    renderWidget();
    await openDay15();
    expect(screen.getByText('All day')).toBeInTheDocument();
  });

  test('creates a real event in the browser time zone and refetches', async () => {
    mockApi.create.mockResolvedValue({ id: 7 } as EventRecord);
    renderWidget();
    await openDay15();

    fireEvent.click(screen.getByRole('button', { name: /New Event/ }));
    fireEvent.change(screen.getByPlaceholderText('Event title'), {
      target: { value: '  Lunch  ' },
    });
    fireEvent.change(screen.getByPlaceholderText('Description (optional)'), {
      target: { value: 'with Sam' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }));

    await waitFor(() => expect(mockApi.create).toHaveBeenCalledTimes(1));
    expect(mockApi.create).toHaveBeenCalledWith({
      title: 'Lunch',
      description: 'with Sam',
      startLocal: '2026-06-15T10:00',
      endLocal: '2026-06-15T11:00',
      timezone: deviceTimeZone(),
    });
    await waitFor(() => expect(mockApi.instances).toHaveBeenCalledTimes(2));
  });

  test('blocks an end before the start', async () => {
    renderWidget();
    await openDay15();

    fireEvent.click(screen.getByRole('button', { name: /New Event/ }));
    fireEvent.change(screen.getByPlaceholderText('Event title'), { target: { value: 'Oops' } });
    const [, end] = document.querySelectorAll('input[type="datetime-local"]');
    fireEvent.change(end!, { target: { value: '2026-06-15T09:00' } });

    const create = screen.getByRole('button', { name: 'Create Event' }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect(screen.getByText('End must be on or after start.')).toBeInTheDocument();
    fireEvent.click(create);
    expect(mockApi.create).not.toHaveBeenCalled();
  });
});
