import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const { shades, setShade } = vi.hoisted(() => ({ shades: vi.fn(), setShade: vi.fn() }));

vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return { ...actual, coversApi: { shades, setShade } };
});

const { resetCoverShades, useCoverShades } = await import('./useCoverShades.ts');

beforeEach(() => {
  resetCoverShades();
  shades.mockReset();
  setShade.mockReset();
});

describe('useCoverShades (fix 63/66 covers)', () => {
  test('loads shades for the keys, fetches again only when the keys change', async () => {
    shades.mockResolvedValueOnce({ a: 3, b: 7 }).mockResolvedValueOnce({ c: 1 });
    const { result, rerender } = renderHook(({ keys }) => useCoverShades('project', keys), {
      initialProps: { keys: ['b', 'a'] },
    });
    await waitFor(() => expect(result.current.shades).toEqual({ a: 3, b: 7 }));
    expect(shades).toHaveBeenCalledWith('project', ['a', 'b']);
    rerender({ keys: ['a', 'b'] });
    expect(shades).toHaveBeenCalledTimes(1);
    rerender({ keys: ['a', 'b', 'c'] });
    await waitFor(() => expect(result.current.shades).toEqual({ a: 3, b: 7, c: 1 }));
    expect(shades).toHaveBeenLastCalledWith('project', ['c']); // only the unseen key
  });

  test('one cache: a second screen sees the shades and a repick at once; reset clears it', async () => {
    shades.mockResolvedValueOnce({ a: 4 });
    setShade.mockResolvedValue(5);
    const list = renderHook(() => useCoverShades('playlist', ['a']));
    await waitFor(() => expect(list.result.current.shades.a).toBe(4));
    const detail = renderHook(() => useCoverShades('playlist', ['a']));
    expect(detail.result.current.shades.a).toBe(4);
    expect(shades).toHaveBeenCalledTimes(1);
    act(() => detail.result.current.setShade('a', 5));
    expect(list.result.current.shades.a).toBe(5);
    act(() => resetCoverShades());
    expect(list.result.current.shades).toEqual({});
  });

  test('a repick shows at once and rolls back when the save fails', async () => {
    shades.mockResolvedValueOnce({ a: 2 });
    setShade.mockRejectedValueOnce(new Error('down'));
    const { result } = renderHook(() => useCoverShades('album', ['a']));
    await waitFor(() => expect(result.current.shades.a).toBe(2));
    act(() => result.current.setShade('a', 9));
    expect(result.current.shades.a).toBe(9);
    await waitFor(() => expect(result.current.shades.a).toBe(2));
    expect(setShade).toHaveBeenCalledWith('album', 'a', 9);
  });

  test('no keys, no call; a failed fetch leaves the tiles on their default', async () => {
    renderHook(() => useCoverShades('folder', []));
    expect(shades).not.toHaveBeenCalled();
    shades.mockRejectedValueOnce(new Error('down'));
    const { result } = renderHook(() => useCoverShades('folder', ['x']));
    await waitFor(() => expect(shades).toHaveBeenCalledTimes(1));
    expect(result.current.shades).toEqual({});
  });
});
