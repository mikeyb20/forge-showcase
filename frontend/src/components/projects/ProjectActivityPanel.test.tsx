import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { ServiceUnavailableError } from '@forge/sdk';
import type { ProjectActivity } from '@forge/sdk';
import { ProjectActivityPanel } from './ProjectActivityPanel.tsx';

const api = vi.hoisted(() => ({ getActivity: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  projectsApi: { getActivity: api.getActivity },
}));

function activity(over: Partial<ProjectActivity> = {}): ProjectActivity {
  return {
    repo: 'mikeyb20/forge',
    commits: [
      {
        sha: 'aaa1111222',
        message: 'To-dos: changes show at once (#146)',
        date: '2026-12-10T10:05:00Z',
        author: 'mikeyb20',
        url: 'https://github.com/mikeyb20/forge/commit/aaa1111222',
      },
      { sha: 'bbb2222333', message: 'Bad link', date: null, author: null, url: 'javascript:alert(1)' },
    ],
    commits_error: null,
    commits_stale: false,
    note: {
      name: 'forge',
      note: 'Round 2 merged',
      next_step: 'Projects page',
      updated_at: '2026-12-09T21:00:00-05:00',
      status: 'active',
      maturity: 'production',
    },
    note_error: null,
    ...over,
  };
}

beforeEach(() => {
  api.getActivity.mockReset();
});

describe('item 42: ProjectActivityPanel', () => {
  test('shows the note, next step, maturity and linked commits', async () => {
    api.getActivity.mockResolvedValue(activity());
    render(<ProjectActivityPanel projectId={7} />);
    expect(await screen.findByText('Round 2 merged')).toBeInTheDocument();
    expect(api.getActivity).toHaveBeenCalledWith(7);
    expect(screen.getByText('Projects page')).toBeInTheDocument();
    expect(screen.getByText('In production')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'To-dos: changes show at once (#146)' });
    expect(link).toHaveAttribute('href', 'https://github.com/mikeyb20/forge/commit/aaa1111222');
    expect(screen.getByText(/aaa1111 · mikeyb20 ·/)).toBeInTheDocument();
    // A non-http link is never rendered as a link.
    expect(screen.queryByRole('link', { name: 'Bad link' })).toBeNull();
    expect(screen.getByText('Bad link')).toBeInTheDocument();
  });

  test('no note: only the commits; GitHub error: said in place of the commits', async () => {
    api.getActivity.mockResolvedValue(
      activity({ note: null, commits: null, commits_error: 'GitHub denied access (403)' }),
    );
    render(<ProjectActivityPanel projectId={7} />);
    expect(await screen.findByText('GitHub denied access (403)')).toBeInTheDocument();
    expect(screen.queryByText("Where it's at")).toBeNull();
  });

  test('empty repo and stale copy', async () => {
    api.getActivity.mockResolvedValue(activity({ commits: [], commits_stale: true, note: null }));
    render(<ProjectActivityPanel projectId={7} />);
    expect(await screen.findByText('No commits yet.')).toBeInTheDocument();
    expect(screen.getByText('(refreshing)')).toBeInTheDocument();
  });

  test('a failed load says so', async () => {
    api.getActivity.mockRejectedValue(new ServiceUnavailableError('Still fetching. Try again in a moment.'));
    render(<ProjectActivityPanel projectId={7} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Still fetching');
  });
});
