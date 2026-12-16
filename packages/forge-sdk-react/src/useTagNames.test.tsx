import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

const { names } = vi.hoisted(() => ({ names: vi.fn() }));

vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return { ...actual, tagsApi: { names } };
});

const { useTagNames } = await import('./useTagNames.ts');

describe('useTagNames', () => {
  test('loads the names, reloads on demand, and keeps [] when the fetch fails', async () => {
    names.mockResolvedValueOnce(['cli', 'rust']).mockResolvedValueOnce(['cli', 'rust', 'web']);
    const { result } = renderHook(() => useTagNames());
    await waitFor(() => expect(result.current.names).toEqual(['cli', 'rust']));
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.names).toEqual(['cli', 'rust', 'web']));

    names.mockRejectedValueOnce(new Error('down'));
    const failed = renderHook(() => useTagNames());
    await waitFor(() => expect(names).toHaveBeenCalledTimes(3));
    expect(failed.result.current.names).toEqual([]);
  });
});
