import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { WidgetConfig } from '@forge/sdk';

// Fix item 60: Dashboard edit mode, greeting, and no Calendar/To-dos widgets beside My day.
vi.mock('../components/layout/AppShell.tsx', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, role: 'admin', username: 'michael', displayName: 'Michael' } }),
}));
vi.mock('../components/dashboard/CalendarWidget.tsx', () => ({ CalendarWidget: () => <p>calendar body</p> }));
vi.mock('../components/dashboard/TodosWidget.tsx', () => ({ TodosWidget: () => <p>todos body</p> }));
vi.mock('../components/dashboard/ClockWidget.tsx', () => ({ ClockWidget: () => <p>clock body</p> }));
vi.mock('../components/dashboard/TodaysBriefWidget.tsx', () => ({ TodaysBriefWidget: () => <p>brief body</p> }));

const api = vi.hoisted(() => ({ getWidgets: vi.fn(), saveWidgets: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  dashboardApi: api,
}));

import { DashboardPage } from './DashboardPage.tsx';

const w = (widget_type: WidgetConfig['widget_type'], x: number, y: number): WidgetConfig => ({
  widget_type, position_x: x, position_y: y, width: 1, height: 2, config: {},
});
const WIDGETS = [w('todays_brief', 0, 0), w('calendar', 1, 0), w('todos', 2, 0), w('clock', 3, 0)];

let wide = false;
beforeEach(() => {
  wide = false;
  localStorage.clear();
  api.getWidgets.mockReset().mockResolvedValue({ widgets: WIDGETS });
  api.saveWidgets.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q === '(min-width: 1536px)' ? wide : false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 10, 8, 30));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Dashboard (fix 60)', () => {
  test('fix 60: greets by display name with the date', async () => {
    render(<DashboardPage />);
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Good morning, Michael');
    expect(screen.getByText(/Thursday, December 10/)).toBeInTheDocument();
    await screen.findByText('clock body');
  });

  test('fix 60: ✕ and Add widget show only in Edit layout; Done leaves it', async () => {
    render(<DashboardPage />);
    await screen.findByText('clock body');
    expect(screen.queryByRole('button', { name: /^Remove .* widget$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add widget' })).toBeNull();
    const edit = screen.getByRole('button', { name: 'Edit layout' });
    expect(edit.className).toContain('bg-tonal');
    fireEvent.click(edit);
    expect(screen.getByRole('button', { name: 'Remove Clock widget' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add widget' }).className).toContain('bg-tonal');
    expect(document.querySelectorAll('.widget-drag-handle').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('button', { name: 'Remove Clock widget' })).toBeNull();
    expect(document.querySelectorAll('.widget-drag-handle')).toHaveLength(0);
  });

  test('fix 60: removing a widget in edit mode saves the layout', async () => {
    vi.useRealTimers();
    render(<DashboardPage />);
    await screen.findByText('clock body');
    fireEvent.click(screen.getByRole('button', { name: 'Edit layout' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Clock widget' }));
    expect(screen.queryByText('clock body')).toBeNull();
    await vi.waitFor(() => expect(api.saveWidgets).toHaveBeenCalled(), { timeout: 2000 });
    const saved = api.saveWidgets.mock.calls.at(-1)![0] as WidgetConfig[];
    expect(saved.map((x) => x.widget_type)).toEqual(['todays_brief', 'calendar', 'todos']);
  });

  test('fix 60: Calendar and To-dos widgets step aside while My day shows (>= 1536 px)', async () => {
    wide = true;
    render(<DashboardPage />);
    await screen.findByText('brief body');
    expect(screen.queryByText('calendar body')).toBeNull();
    expect(screen.queryByText('todos body')).toBeNull();
    expect(screen.getByText('clock body')).toBeInTheDocument();
  });

  test('fix 60: they show when My day is folded or the window is narrower', async () => {
    render(<DashboardPage />);
    expect(await screen.findByText('calendar body')).toBeInTheDocument();
    expect(screen.getByText('todos body')).toBeInTheDocument();
  });

  test('fix 60: a folded My day leaves them on the dashboard', async () => {
    wide = true;
    localStorage.setItem('myday_collapsed', 'true');
    render(<DashboardPage />);
    expect(await screen.findByText('calendar body')).toBeInTheDocument();
  });

  test('fix 60: a failed load shows an error state with Try again', async () => {
    api.getWidgets.mockRejectedValueOnce(new Error('Server unreachable'));
    render(<DashboardPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Server unreachable');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('clock body')).toBeInTheDocument();
  });
});
