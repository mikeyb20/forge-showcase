import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { GameBuilds } from '@forge/sdk';

const api = vi.hoisted(() => ({ builds: vi.fn(), rebuild: vi.fn(), makeLive: vi.fn(), rollback: vi.fn() }));
vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  gamesApi: api,
}));
const { GameBuildsPanel } = await import('./GameBuildsPanel.tsx');

const m = (commit: string, live: boolean, sv = '1') => ({
  slug: 'arcane_bastion', title: 'Arcane Bastion', repo: null, commit, builtAt: '2026-12-13T10:00:00Z',
  sizeBytes: null, saveVersion: sv, live,
});
const data: GameBuilds = {
  live: m('aaaaaaa', true),
  waiting: m('ccccccc', false, '2'),
  builds: [m('ccccccc', false, '2'), m('aaaaaaa', true), m('bbbbbbb', false)],
  lastBuild: { at: '2026-12-13T10:00:00Z', commit: 'ccccccc', ok: false, step: 'check', logTail: 'no ready line in 60 s' },
  requests: [{ id: 'r1', action: 'rebuild', commit: null, at: '2026-12-13T10:00:00Z', doneAt: null, ok: null, message: null }],
  nextCursor: null,
};

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset());
  api.builds.mockResolvedValue(data);
});

describe('GameBuildsPanel (fix item 80, G4)', () => {
  test('shows live, waiting, earlier builds, pending requests and the failed log', async () => {
    render(<GameBuildsPanel slug="arcane_bastion" />);
    const panel = await screen.findByTestId('game-builds');
    expect(panel).toHaveTextContent('Build aaaaaaa, 13 Dec 2026, save version 1');
    expect(panel).toHaveTextContent('Waiting for your OK (save version changed)');
    expect(panel).toHaveTextContent('Build bbbbbbb');
    expect(panel).toHaveTextContent('Waiting on the build service');
    expect(panel).toHaveTextContent('Failed at check, ccccccc');
    expect(screen.getByText('no ready line in 60 s')).toBeInTheDocument();
  });

  test('buttons send rebuild, make-live (waiting build) and rollback', async () => {
    const changed = vi.fn();
    render(<GameBuildsPanel slug="arcane_bastion" onChanged={changed} />);
    await screen.findByTestId('game-builds');
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild now' }));
    await waitFor(() => expect(api.rebuild).toHaveBeenCalledWith('arcane_bastion'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Make live' })[0]!);
    await waitFor(() => expect(api.makeLive).toHaveBeenCalledWith('arcane_bastion', 'ccccccc'));
    fireEvent.click(screen.getByRole('button', { name: 'Roll back' }));
    await waitFor(() => expect(api.rollback).toHaveBeenCalledWith('arcane_bastion'));
    await waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
  });

  test('a refused action shows the server message', async () => {
    api.rebuild.mockRejectedValueOnce(new Error('A rebuild is already waiting'));
    render(<GameBuildsPanel slug="arcane_bastion" />);
    await screen.findByTestId('game-builds');
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A rebuild is already waiting');
  });
});
