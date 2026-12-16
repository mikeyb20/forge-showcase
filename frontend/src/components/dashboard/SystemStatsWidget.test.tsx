import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { dashboardApi } from '@forge/sdk';
import type { StatsResponse } from '@forge/sdk';
import { SystemStatsWidget } from './SystemStatsWidget.tsx';
import { BACKUP_STALE_HOURS, describeBackup } from './backupStatus.ts';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  dashboardApi: { getStats: vi.fn() },
}));
vi.mock('../../hooks/useWebSocket.ts', () => ({
  useWebSocket: () => ({ subscribe: () => () => {}, send: vi.fn(), isConnected: false }),
}));

const NOW = new Date('2026-12-05T12:00:00Z');
const HOUR = 60 * 60 * 1000;

function stats(lastBackupAt: string | null | undefined): StatsResponse {
  return {
    cpu_percent: 10,
    memory_percent: 20,
    memory_used_bytes: 1,
    memory_total_bytes: 2,
    disk_percent: 30,
    disk_used_bytes: 1,
    disk_total_bytes: 2,
    active_connections: 1,
    ws_connections: 0,
    uptime_seconds: 7200,
    timestamp: NOW.toISOString(),
    ...(lastBackupAt === undefined ? {} : { last_backup_at: lastBackupAt }),
  };
}

describe('describeBackup', () => {
  test('relative time, stale only past the outage-drill limit', () => {
    expect(BACKUP_STALE_HOURS).toBe(26);
    const fresh = describeBackup(new Date(NOW.getTime() - 5 * HOUR).toISOString(), NOW);
    expect(fresh).toEqual({ text: 'Backup: 5 hours ago', stale: false });
    expect(describeBackup(new Date(NOW.getTime() - 26 * HOUR).toISOString(), NOW)?.stale).toBe(false);
    expect(describeBackup(new Date(NOW.getTime() - 27 * HOUR).toISOString(), NOW)?.stale).toBe(true);
  });

  test('null is never (stale); undefined hides the line', () => {
    expect(describeBackup(null, NOW)).toEqual({ text: 'Backup: never', stale: true });
    expect(describeBackup(undefined, NOW)).toBeNull();
  });
});

describe('SystemStatsWidget backup line', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  test('recent backup in normal text next to uptime', async () => {
    vi.mocked(dashboardApi.getStats).mockResolvedValue(stats('2026-12-05T02:00:00-05:00'));
    render(<SystemStatsWidget />);
    const line = await screen.findByText('Backup: 5 hours ago');
    expect(line).not.toHaveClass('text-error');
    expect(screen.getByText('Up: 2h 0m')).toBeInTheDocument();
  });

  test('overdue backup in the error colour', async () => {
    vi.mocked(dashboardApi.getStats).mockResolvedValue(stats('2026-12-03T12:00:00Z'));
    render(<SystemStatsWidget />);
    expect(await screen.findByText('Backup: 2 days ago')).toHaveClass('text-error');
  });

  test('no recorded backup reads never, in the error colour', async () => {
    vi.mocked(dashboardApi.getStats).mockResolvedValue(stats(null));
    render(<SystemStatsWidget />);
    expect(await screen.findByText('Backup: never')).toHaveClass('text-error');
  });

  test('older server without the field shows no backup line', async () => {
    vi.mocked(dashboardApi.getStats).mockResolvedValue(stats(undefined));
    render(<SystemStatsWidget />);
    await screen.findByText('Up: 2h 0m');
    expect(screen.queryByText(/Backup:/)).toBeNull();
  });
});

describe('SystemStatsWidget layout (fix 60)', () => {
  afterEach(() => vi.clearAllMocks());

  test('fix 60: the three gauges share the width and scale down, so "Disk" is never cut off', async () => {
    vi.mocked(dashboardApi.getStats).mockResolvedValue(stats(null));
    render(<SystemStatsWidget />);
    const disk = await screen.findByText('Disk');
    const row = disk.closest('div.grid')!;
    expect(row.className).toContain('grid-cols-3');
    expect(row.querySelectorAll('svg[viewBox="0 0 72 72"]')).toHaveLength(3);
    row.querySelectorAll('svg[viewBox="0 0 72 72"]').forEach((svg) => expect(svg.getAttribute('width')).toBeNull());
  });

  test('fix 60: a failed load shows an error with Try again, not an endless Loading', async () => {
    vi.mocked(dashboardApi.getStats).mockRejectedValueOnce(new Error('down'));
    render(<SystemStatsWidget />);
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load server stats.");
    vi.mocked(dashboardApi.getStats).mockResolvedValue(stats(null));
    screen.getByRole('button', { name: 'Try again' }).click();
    expect(await screen.findByText('Disk')).toBeInTheDocument();
  });
});
