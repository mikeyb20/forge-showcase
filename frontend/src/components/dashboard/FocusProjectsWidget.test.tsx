import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ForbiddenError, dashboardApi } from '@forge/sdk';
import type { FocusProjectsResponse } from '@forge/sdk';
import { FocusProjectsWidget } from './FocusProjectsWidget.tsx';

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  dashboardApi: { getFocusProjects: vi.fn() },
}));

const mockApi = vi.mocked(dashboardApi);

function projects(stale = false): FocusProjectsResponse {
  return {
    projects: [
      { name: 'forge', note: 'CI landed', next_step: 'Dashboard widgets',
        updated_at: '2026-11-28T21:00:00-05:00', status: 'active', maturity: 'product' },
      { name: 'arc_os', note: '', next_step: '', updated_at: '', status: '', maturity: null },
    ],
    truncated: false,
    fetched_at: '2026-12-08T10:00:00Z',
    stale,
  };
}

describe('FocusProjectsWidget', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date('2026-12-08T12:00:00Z') });
  });
  afterEach(() => vi.useRealTimers());

  test('name, maturity chip, next step and note age in focus order', async () => {
    mockApi.getFocusProjects.mockResolvedValue(projects());
    render(<FocusProjectsWidget />);
    expect(await screen.findByText('forge')).toBeInTheDocument();
    expect(screen.getByText('real product')).toBeInTheDocument();
    expect(screen.getByText('Next: Dashboard widgets')).toBeInTheDocument();
    expect(screen.getByText('updated 9d ago')).toBeInTheDocument();
    expect(screen.getByText('arc_os')).toBeInTheDocument();
    expect(screen.getByText('no note')).toBeInTheDocument();
    expect(screen.getByText('No next step noted')).toBeInTheDocument();
    expect(screen.getByText('2 in focus')).toBeInTheDocument();
    expect(screen.queryByText('(not updated)')).not.toBeInTheDocument();
  });

  test('stale copy is labelled and refresh reloads', async () => {
    mockApi.getFocusProjects.mockResolvedValue(projects(true));
    render(<FocusProjectsWidget />);
    expect(await screen.findByText('(not updated)')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Refresh focus projects'));
    await waitFor(() => expect(mockApi.getFocusProjects).toHaveBeenCalledTimes(2));
  });

  test('403 says it is the owner\'s alone', async () => {
    mockApi.getFocusProjects.mockRejectedValue(new ForbiddenError('nope'));
    render(<FocusProjectsWidget />);
    expect(await screen.findByText('Only the automation owner can see this.')).toBeInTheDocument();
  });
});
