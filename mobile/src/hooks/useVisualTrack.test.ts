// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const { mockMediaApi } = vi.hoisted(() => ({ mockMediaApi: { getVisual: vi.fn() } }));

vi.mock('@forge/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@forge/sdk')>()),
  mediaApi: mockMediaApi,
}));

import { NotFoundError, ServiceUnavailableError } from '@forge/sdk';
import { useVisualTrack, visualTrackCache } from './useVisualTrack.ts';

const body = (id: number) => ({
  file_id: id,
  version: 1,
  fps: 20,
  bands: 2,
  frame_count: 2,
  duration_seconds: 0.1,
  frames: 'AP+AQA==',
});

beforeEach(() => {
  mockMediaApi.getVisual.mockReset();
  visualTrackCache.clear();
});

describe('useVisualTrack', () => {
  test('loads, decodes and caches a track', async () => {
    mockMediaApi.getVisual.mockResolvedValue(body(1));
    const { result } = renderHook(() => useVisualTrack(1));
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.track!.bands).toBe(2);

    // A second mount is served from the cache without a request.
    const again = renderHook(() => useVisualTrack(1));
    expect(again.result.current.status).toBe('ready');
    expect(mockMediaApi.getVisual).toHaveBeenCalledTimes(1);
  });

  test('404 settles on unavailable and is remembered', async () => {
    mockMediaApi.getVisual.mockRejectedValue(new NotFoundError('nope'));
    const { result } = renderHook(() => useVisualTrack(2));
    await waitFor(() => expect(result.current.status).toBe('unavailable'));
    expect(visualTrackCache.has(2)).toBe(true);
    expect(mockMediaApi.getVisual).toHaveBeenCalledTimes(1);
  });

  test('retries while preparing', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mockMediaApi.getVisual
        .mockRejectedValueOnce(new ServiceUnavailableError('Visual track is being prepared'))
        .mockResolvedValueOnce(body(3));
      const { result } = renderHook(() => useVisualTrack(3));
      await vi.advanceTimersByTimeAsync(1100);
      await waitFor(() => expect(result.current.status).toBe('ready'));
      expect(mockMediaApi.getVisual).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a track change cancels the old load', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mockMediaApi.getVisual.mockImplementation(async (id: number) => {
        if (id === 4) throw new ServiceUnavailableError('Visual track is being prepared');
        return body(id);
      });
      const { result, rerender } = renderHook(({ id }) => useVisualTrack(id), {
        initialProps: { id: 4 },
      });
      rerender({ id: 5 });
      await waitFor(() => expect(result.current.status).toBe('ready'));
      await vi.advanceTimersByTimeAsync(20_000);
      // Track 4 made its first request only; its retries were cancelled.
      expect(mockMediaApi.getVisual.mock.calls.filter(([id]) => id === 4)).toHaveLength(1);
      expect(result.current.status).toBe('ready');
    } finally {
      vi.useRealTimers();
    }
  });

  test('no file id is idle', () => {
    const { result } = renderHook(() => useVisualTrack(null));
    expect(result.current.status).toBe('idle');
    expect(mockMediaApi.getVisual).not.toHaveBeenCalled();
  });
});
