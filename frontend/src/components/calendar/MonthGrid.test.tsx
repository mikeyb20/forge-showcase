import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { THEMES, THEME_NAMES } from '@forge/sdk';
import type { DayGroup, EventInstance } from '@forge/sdk';
import { MonthGrid } from './MonthGrid.tsx';

// WCAG 2.x contrast for #rrggbb colours.
function luminance(hex: string): number {
  const lin = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

const noop = () => {};

function inst(title: string, startUtc: string): EventInstance {
  return {
    eventId: 1,
    startUtc,
    endUtc: startUtc,
    title,
    description: '',
    allDay: false,
    rrule: null,
  };
}

describe('MonthGrid', () => {
  test('renders 42 day cells', () => {
    const { getAllByRole } = render(
      <MonthGrid
        year={2026}
        month={6}
        groups={[]}
        todayKey=""
        onSelectDay={noop}
        onSelectInstance={noop}
      />,
    );
    // With no chips, every button is a day cell.
    expect(getAllByRole('button').length).toBe(42);
  });

  test('places an event chip on its day', () => {
    const groups: DayGroup[] = [
      {
        key: '2026-06-15',
        label: 'June 15, 2026',
        items: [inst('Standup', '2026-06-15T13:00:00.000Z')],
      },
    ];
    const { getByText } = render(
      <MonthGrid
        year={2026}
        month={6}
        groups={groups}
        todayKey=""
        onSelectDay={noop}
        onSelectInstance={noop}
      />,
    );
    expect(getByText('Standup')).toBeTruthy();
  });

  test('dims out-of-month days', () => {
    // June 2026 starts on a Monday → the trailing July days are out of month.
    const { getAllByRole } = render(
      <MonthGrid
        year={2026}
        month={6}
        groups={[]}
        todayKey=""
        onSelectDay={noop}
        onSelectInstance={noop}
      />,
    );
    const dimmed = getAllByRole('button').filter((b) =>
      b.className.includes('bg-surface-primary/40'),
    );
    expect(dimmed.length).toBeGreaterThan(0);
  });

  const dec: DayGroup[] = [
    {
      key: '2026-12-10',
      label: 'December 10, 2026',
      items: [inst('Stand-up', '2026-12-10T13:30:00.000Z'), inst('Lunch', '2026-12-10T17:00:00.000Z')],
    },
  ];

  test('fix 67 (K1): a chip shows the title first and the time small after it', () => {
    render(
      <MonthGrid year={2026} month={12} groups={dec} todayKey="" onSelectDay={noop} onSelectInstance={noop} />,
    );
    const chip = screen.getByTitle(/^Stand-up · /);
    expect(chip.firstElementChild?.textContent).toBe('Stand-up');
    expect(chip.lastElementChild?.textContent).toMatch(/^· \d{1,2}:\d{2}/);
    expect(chip.lastElementChild?.className).toContain('text-text-muted');
  });

  test("fix 67 (K2): today's number is on-accent on the accent circle, nothing overrides it", () => {
    const { container } = render(
      <MonthGrid year={2026} month={12} groups={[]} todayKey="2026-12-10" onSelectDay={noop} onSelectInstance={noop} />,
    );
    const today = Array.from(container.querySelectorAll('span')).find((el) => el.className.includes('bg-accent '))!;
    expect(today.textContent).toBe('10');
    expect(today.className).toContain('text-on-accent');
    expect(today.className).not.toMatch(/text-text-(primary|muted)/);
  });

  test.each(THEME_NAMES.flatMap((n) => (['light', 'dark'] as const).map((m) => [n, m] as const)))(
    "fix 67 (K2): today's number passes 4.5:1 in %s %s",
    (name, mode) => {
      const c = THEMES[name][mode];
      expect(contrast(c.onAccent, c.accent)).toBeGreaterThanOrEqual(4.5);
    },
  );

  test('fix 67 (K1): the phone month shows dots, not chips, and a tap selects the day', () => {
    const onSelectDay = vi.fn();
    render(
      <MonthGrid
        year={2026}
        month={12}
        groups={dec}
        todayKey="2026-12-10"
        onSelectDay={onSelectDay}
        onSelectInstance={noop}
        compact
        selectedKey="2026-12-10"
      />,
    );
    expect(screen.queryByText('Stand-up')).toBeNull();
    const day = screen.getByRole('button', { name: '2026-12-10, 2 items' });
    expect(day).toHaveAttribute('aria-pressed', 'true');
    expect(day.querySelectorAll('.rounded-full.bg-accent.w-1\\.5').length).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: '2026-12-11' }));
    expect(onSelectDay).toHaveBeenCalledWith('2026-12-11');
  });
});
