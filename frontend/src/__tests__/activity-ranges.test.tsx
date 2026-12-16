import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { getGlobalActivity } = vi.hoisted(() => ({ getGlobalActivity: vi.fn() }));
vi.mock('@forge/sdk', async (orig) => {
  const real = await orig<typeof import('@forge/sdk')>();
  return { ...real, activityApi: { ...real.activityApi, getGlobalActivity } };
});

const observerCallbacks: Array<(e: Array<{ isIntersecting: boolean }>) => void> = [];

import { ActivityFeed } from '../components/activity/ActivityFeed.tsx';

beforeEach(() => {
  getGlobalActivity.mockReset();
  getGlobalActivity.mockResolvedValue({ activities: [], has_more: false });
  observerCallbacks.length = 0;
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = class {
    constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) { observerCallbacks.push(cb); }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

function renderFeed() {
  return render(<MemoryRouter><ActivityFeed scope="global" /></MemoryRouter>);
}

describe('activity ranges (F-25)', () => {
  test('AC-108: shows the six range chips and opens on 30 days', async () => {
    renderFeed();
    const group = screen.getByRole('group', { name: 'Date range' });
    const labels = Array.from(group.querySelectorAll('button')).map(b => b.textContent);
    expect(labels).toEqual(['Today', '7 days', '30 days', '3 months', '12 months', 'All']);
    expect(screen.getByRole('button', { name: '30 days' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(getGlobalActivity).toHaveBeenCalled());
    const [, , range] = getGlobalActivity.mock.calls[0]!.slice(0) as [unknown, unknown, { from: string }];
    const days = (Date.now() - Date.parse(range.from)) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });

  test('AC-108: a chip works together with the type filter; All sends no bound', async () => {
    renderFeed();
    await waitFor(() => expect(getGlobalActivity).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText('Activity type'), { target: { value: 'user.login' } });
    await waitFor(() => expect(getGlobalActivity).toHaveBeenCalledTimes(2));
    expect(getGlobalActivity.mock.calls[1]![1]).toBe('user.login');
    expect(getGlobalActivity.mock.calls[1]![2]).toHaveProperty('from');
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(getGlobalActivity).toHaveBeenCalledTimes(3));
    expect(getGlobalActivity.mock.calls[2]![1]).toBe('user.login');
    expect(getGlobalActivity.mock.calls[2]![2]).toBeUndefined();
  });

  test('AC-108: paging keeps the same range bound', async () => {
    getGlobalActivity.mockResolvedValueOnce({
      activities: [{ id: 1, user_id: 1, action: 'user.login', entity_type: null, entity_id: null, metadata: {}, created_at: new Date().toISOString() }],
      has_more: true,
      next_cursor: { created_at: '2026-12-01T00:00:00Z', id: 1 },
    });
    renderFeed();
    await waitFor(() => expect(getGlobalActivity).toHaveBeenCalledTimes(1));
    const first = getGlobalActivity.mock.calls[0]![2];
    await waitFor(() => expect(screen.queryByText('No activity in this range')).toBeNull());
    act(() => observerCallbacks.at(-1)!([{ isIntersecting: true }]));
    await waitFor(() => expect(getGlobalActivity).toHaveBeenCalledTimes(2));
    expect(getGlobalActivity.mock.calls[1]![0]).toEqual({ cursor_created_at: '2026-12-01T00:00:00Z', cursor_id: 1 });
    expect(getGlobalActivity.mock.calls[1]![2]).toEqual(first);
  });

  test('AC-110: an empty range says "No activity in this range"', async () => {
    renderFeed();
    expect(await screen.findByText('No activity in this range')).toBeInTheDocument();
  });
});
