import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ProjectActivity } from '@forge/sdk';

const { getActivity } = vi.hoisted(() => ({ getActivity: vi.fn() }));
vi.mock('@forge/sdk', async () => {
  const actual = await vi.importActual<typeof import('@forge/sdk')>('@forge/sdk');
  return { ...actual, projectsApi: { getActivity } };
});
const { useProjectActivity } = await import('./useProjectActivity.ts');

const activity = { repo: 'mikeyb20/forge', commits: [], commits_error: null, commits_stale: false,
  note: null, note_error: null } as ProjectActivity;

beforeEach(() => {
  getActivity.mockReset();
});

describe('useProjectActivity (item 42)', () => {
  test('loads the activity for the owner', async () => {
    getActivity.mockResolvedValueOnce(activity);
    const { result } = renderHook(() => useProjectActivity(9, true));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.activity).toEqual(activity));
    expect(getActivity).toHaveBeenCalledWith(9);
    expect(result.current.loading).toBe(false);
  });

  test('asks nothing when disabled, and reports a failed load', async () => {
    const off = renderHook(() => useProjectActivity(9, false));
    expect(off.result.current.loading).toBe(false);
    expect(getActivity).not.toHaveBeenCalled();
    getActivity.mockRejectedValueOnce(new Error('down'));
    const { result } = renderHook(() => useProjectActivity(9, true));
    await waitFor(() => expect(result.current.error).toBe('down'));
  });
});
