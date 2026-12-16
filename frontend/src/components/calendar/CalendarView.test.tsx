import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, within } from '@testing-library/react';
import { CalendarView } from './CalendarView.tsx';
import type { EventInstance } from '@forge/sdk';

const PHONE_QUERY = '(max-width: 639px)';

/** Pretend to be a phone (< 640 px) or a desktop for matchMedia. */
function setPhone(phone: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: phone && q === PHONE_QUERY,
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}
const realMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = realMatchMedia;
  instances.mockReset();
  instances.mockImplementation(async () => ({ instances: [], truncated: false }));
});

function pad(n: number) {
  return String(n).padStart(2, '0');
}
function localKey(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function renderView() {
  return render(
    <MemoryRouter>
      <CalendarView />
    </MemoryRouter>,
  );
}

const { instances } = vi.hoisted(() => ({
  instances: vi.fn(async (): Promise<{ instances: EventInstance[]; truncated: boolean }> => ({ instances: [], truncated: false })),
}));
vi.mock('@forge/sdk', async (importOriginal) => {
  const real = await importOriginal<typeof import('@forge/sdk')>();
  return { ...real, eventsApi: { ...real.eventsApi, instances } };
});

describe('CalendarView (AC-150)', () => {
  test('same outer padding as other pages; the controls row starts with the month navigation', async () => {
    const { container } = render(
      <MemoryRouter>
        <CalendarView />
      </MemoryRouter>,
    );
    await waitFor(() => expect(instances).toHaveBeenCalled());
    const outer = container.firstElementChild as HTMLElement;
    // Other pages (Activity, Admin config, Invites, Calculator) use p-6 and a centred max width.
    expect(outer.className).toContain('p-6');
    expect(outer.className).toContain('mx-auto');
    const controls = outer.firstElementChild as HTMLElement;
    // The visible title moved to the header (AC-69); only a screen-reader h1 stays.
    expect(controls.querySelector('h1')?.className).toContain('sr-only');
    const firstVisible = Array.from(controls.children).find((c) => c.tagName !== 'H1');
    expect(firstVisible?.contains(screen.getByLabelText('Previous month'))).toBe(true);
  });
});

describe('Calendar layout (fix list 67)', () => {
  test('fix 67: a phone opens on Agenda', async () => {
    setPhone(true);
    renderView();
    await waitFor(() => expect(instances).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Agenda' }).className).toContain('bg-accent');
    expect(screen.queryByLabelText('Previous month')).toBeNull();
  });

  test('fix 67: a desktop opens on Month', async () => {
    setPhone(false);
    renderView();
    await waitFor(() => expect(instances).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Month' }).className).toContain('bg-accent');
  });

  test("fix 67: on a phone's month, tapping a day lists its events under the grid", async () => {
    setPhone(true);
    const now = new Date();
    const other = new Date(now.getFullYear(), now.getMonth(), now.getDate() === 15 ? 16 : 15, 9, 30);
    instances.mockImplementation(async () => ({
      instances: [
        { eventId: 7, startUtc: other.toISOString(), endUtc: other.toISOString(), title: 'Dentist', description: '', allDay: false, rrule: null },
      ],
      truncated: false,
    }));
    renderView();
    fireEvent.click(await screen.findByRole('button', { name: 'Month' }));
    const todayList = await screen.findByRole('region', { name: /^Events on / });
    expect(within(todayList).getByText('Nothing on this day')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `${localKey(other)}, 1 item` }));
    const list = screen.getByRole('region', { name: /^Events on / });
    expect(within(list).getByText('Dentist')).toBeInTheDocument();
    // A tap selects the day; it doesn't open the new-event box.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('fix 67: a failed load shows an error with Try again, not an empty calendar', async () => {
    setPhone(false);
    instances.mockRejectedValueOnce(new Error('Server is down'));
    renderView();
    expect(await screen.findByText("Couldn't load your events")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText("Couldn't load your events")).toBeNull());
  });
});

