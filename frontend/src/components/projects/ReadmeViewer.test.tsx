import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { errorFromStatus, projectsApi } from '@forge/sdk';
import { ReadmeViewer } from './ReadmeViewer.tsx';

afterEach(() => {
  vi.restoreAllMocks();
});

function mockReadme(result: (id: number, onPending?: (p: { pending: true }) => void) => Promise<{ markdown: string; cached: boolean }>) {
  vi.spyOn(projectsApi, 'getReadme').mockImplementation(result);
  vi.spyOn(projectsApi, 'getRepoStats').mockRejectedValue(errorFromStatus(404, 'Repository not found'));
}

describe('ReadmeViewer', () => {
  test('a 404 "README not found" shows the empty state, not an error', async () => {
    mockReadme(() => Promise.reject(errorFromStatus(404, 'README not found')));
    render(<ReadmeViewer projectId={1} githubUrl="https://github.com/o/r" />);
    expect(await screen.findByText('No README available')).toBeInTheDocument();
    expect(screen.queryByText('Failed to load README')).toBeNull();
    expect(screen.getByText('View on GitHub')).toBeInTheDocument();
  });

  test('a server or gateway failure still shows the load error', async () => {
    mockReadme(() => Promise.reject(errorFromStatus(502, 'Failed to fetch README from GitHub')));
    render(<ReadmeViewer projectId={1} githubUrl="https://github.com/o/r" />);
    expect(await screen.findByText('Failed to load README')).toBeInTheDocument();
  });

  test('renders the README when it loads', async () => {
    mockReadme(() => Promise.resolve({ markdown: '# Hello', cached: false }));
    render(<ReadmeViewer projectId={1} githubUrl="https://github.com/o/r" />);
    expect(await screen.findByRole('heading', { name: 'Hello' })).toBeInTheDocument();
  });

  test('(fix list 32) says it is asking GitHub while the server fetches', async () => {
    let finish: (v: { markdown: string; cached: boolean }) => void = () => {};
    mockReadme((_id, onPending) => {
      onPending?.({ pending: true });
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    render(<ReadmeViewer projectId={1} githubUrl="https://github.com/o/r" />);
    expect(await screen.findByText('Asking GitHub…')).toBeInTheDocument();
    finish({ markdown: '# Later', cached: false });
    expect(await screen.findByRole('heading', { name: 'Later' })).toBeInTheDocument();
  });
});
