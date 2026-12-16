import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi, beforeEach } from 'vitest';
import type { Note } from '@forge/sdk';
import { TodaysBriefWidget } from './TodaysBriefWidget.tsx';

const auth = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../../hooks/useAuth.ts', () => ({
  useAuth: () => ({ user: { id: 1, role: auth.role } }),
}));

const { list, getConfig } = vi.hoisted(() => ({ list: vi.fn(), getConfig: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  notesApi: { list },
  adminConfigApi: { get: getConfig },
}));

function iso(d: Date) {
  // 00:00 local of that day, as the importer stores it.
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).toISOString();
}

function report(id: number, createdAt: string): Note {
  return {
    id, ownerId: 1, title: 'Daily Brief', bodyMd: '# Daily Brief\n\n**Today:** nothing booked.',
    kind: 'report', state: 'filed', url: null, source: 'automation:brief', projectId: null, tags: [],
    createdAt, updatedAt: createdAt,
  };
}

beforeEach(() => {
  list.mockReset();
  getConfig.mockReset();
  auth.role = 'admin';
});

describe("TodaysBriefWidget (AC-58)", () => {
  test("opens today's brief", async () => {
    list.mockResolvedValue({ notes: [report(9, iso(new Date()))], hasMore: false, nextCursor: null });
    getConfig.mockResolvedValue({ config: {} });
    render(<MemoryRouter><TodaysBriefWidget /></MemoryRouter>);
    const link = await screen.findByRole('link');
    expect(link.getAttribute('href')).toBe('/notes/9?kind=report');
    expect(screen.getByText('Daily Brief')).toBeTruthy();
    expect(list).toHaveBeenCalledWith({ kind: 'report', limit: 1 });
  });

  test('no brief today: says so and when the last check ran (admin)', async () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    list.mockResolvedValue({ notes: [report(8, iso(yesterday))], hasMore: false, nextCursor: null });
    const ran = new Date();
    ran.setHours(5, 20, 0, 0);
    getConfig.mockResolvedValue({
      config: { automation_import_status: JSON.stringify({ last_run_at: ran.toISOString(), ok: true }) },
    });
    render(<MemoryRouter><TodaysBriefWidget /></MemoryRouter>);
    expect(await screen.findByText('No brief yet today')).toBeTruthy();
    expect(await screen.findByText(/Last checked 05:20/)).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe('/notes/8?kind=report');
  });

  test('empty state, failed check shown; members never read admin config', async () => {
    auth.role = 'member';
    list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    render(<MemoryRouter><TodaysBriefWidget /></MemoryRouter>);
    expect(await screen.findByText('No brief yet today')).toBeTruthy();
    expect(getConfig).not.toHaveBeenCalled();
    expect(screen.queryByRole('link')).toBeNull();
  });

  test('failed last check shows the error', async () => {
    list.mockResolvedValue({ notes: [], hasMore: false, nextCursor: null });
    getConfig.mockResolvedValue({
      config: {
        automation_import_status: JSON.stringify({
          last_run_at: new Date().toISOString(), ok: false, error: 'GitHub said 401',
        }),
      },
    });
    render(<MemoryRouter><TodaysBriefWidget /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText(/Failed: GitHub said 401/)).toBeTruthy());
  });
});
