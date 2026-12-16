import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Game } from '@forge/sdk';

const { list } = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return { ...actual, gamesApi: { list } };
});
const { resetGames, useGameForProject, useGames } = await import('./useGames.ts');

const bastion: Game = {
  slug: 'arcane_bastion',
  title: 'Arcane Bastion',
  repo: 'mikeyb20/arcane_bastion',
  live: null,
  waiting: null,
};

beforeEach(() => {
  list.mockReset();
  resetGames();
});

describe('useGames (fix item 80)', () => {
  test('one request serves every caller and matches projects by repo', async () => {
    list.mockResolvedValue([bastion]);
    const a = renderHook(() => useGames());
    const b = renderHook(() => useGameForProject('https://github.com/mikeyb20/arcane_bastion'));
    const c = renderHook(() => useGameForProject('https://github.com/mikeyb20/forge'));
    expect(a.result.current.loading).toBe(true);
    await waitFor(() => expect(a.result.current.games).toEqual([bastion]));
    await waitFor(() => expect(b.result.current?.slug).toBe('arcane_bastion'));
    expect(c.result.current).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
  });

  test('asks nothing when disabled or without a repo', () => {
    renderHook(() => useGames(false));
    renderHook(() => useGameForProject(null));
    expect(list).not.toHaveBeenCalled();
  });

  test('a failed load reports the error; refresh asks again', async () => {
    list.mockRejectedValueOnce(new Error('down'));
    const { result } = renderHook(() => useGames());
    await waitFor(() => expect(result.current.error).toBe('down'));
    expect(result.current.loading).toBe(false);
    list.mockResolvedValueOnce([bastion]);
    await act(() => result.current.refresh());
    expect(result.current.games).toEqual([bastion]);
    expect(result.current.error).toBeNull();
  });
});
