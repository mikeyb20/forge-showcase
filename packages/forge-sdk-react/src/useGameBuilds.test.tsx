import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { GameBuilds } from '@forge/sdk';

const api = vi.hoisted(() => ({
  builds: vi.fn(),
  rebuild: vi.fn(),
  makeLive: vi.fn(),
  rollback: vi.fn(),
}));
vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return { ...actual, gamesApi: api };
});
const { GAME_BUILDS_POLL_MS, useGameBuilds } = await import('./useGameBuilds.ts');

const idle: GameBuilds = { live: null, waiting: null, builds: [], lastBuild: null, requests: [], nextCursor: null };
const pending: GameBuilds = {
  ...idle,
  requests: [{ id: 'r1', action: 'rebuild', commit: null, at: 'x', doneAt: null, ok: null, message: null }],
};

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useGameBuilds (fix item 80, G4)', () => {
  test('loads for an admin, asks nothing otherwise', async () => {
    api.builds.mockResolvedValue(idle);
    renderHook(() => useGameBuilds('arcane_bastion', false));
    expect(api.builds).not.toHaveBeenCalled();
    const { result } = renderHook(() => useGameBuilds('arcane_bastion', true));
    await waitFor(() => expect(result.current.builds).toEqual(idle));
    expect(api.builds).toHaveBeenCalledWith('arcane_bastion');
  });

  test('each action calls its endpoint and reloads the builds', async () => {
    api.builds.mockResolvedValue(idle);
    const { result } = renderHook(() => useGameBuilds('arcane_bastion', true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.run({ kind: 'rebuild' }));
    await act(() => result.current.run({ kind: 'make-live', commit: 'abc1234' }));
    await act(() => result.current.run({ kind: 'rollback' }));
    expect(api.rebuild).toHaveBeenCalledWith('arcane_bastion');
    expect(api.makeLive).toHaveBeenCalledWith('arcane_bastion', 'abc1234');
    expect(api.rollback).toHaveBeenCalledWith('arcane_bastion');
    await waitFor(() => expect(api.builds).toHaveBeenCalledTimes(4));
    expect(result.current.busy).toBeNull();
  });

  test('a refused action shows its error', async () => {
    api.builds.mockResolvedValue(idle);
    api.rebuild.mockRejectedValueOnce(new Error('A rebuild is already waiting'));
    const { result } = renderHook(() => useGameBuilds('arcane_bastion', true));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(() => result.current.run({ kind: 'rebuild' }));
    expect(result.current.actionError).toBe('A rebuild is already waiting');
  });

  test('asks again while a request is pending', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.builds.mockResolvedValueOnce(pending).mockResolvedValue(idle);
    const { result } = renderHook(() => useGameBuilds('arcane_bastion', true));
    await waitFor(() => expect(result.current.builds).toEqual(pending));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(GAME_BUILDS_POLL_MS + 10);
    });
    await waitFor(() => expect(result.current.builds).toEqual(idle));
    expect(api.builds).toHaveBeenCalledTimes(2);
  });
});
