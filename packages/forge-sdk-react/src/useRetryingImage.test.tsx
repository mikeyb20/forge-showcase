import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRetryingImage } from './useRetryingImage.ts';

describe('useRetryingImage', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('asks again after each wait, then gives up', () => {
    const { result } = renderHook(() => useRetryingImage('/api/v1/files/7/thumbnail?token=t', [100, 200]));
    expect(result.current.src).toBe('/api/v1/files/7/thumbnail?token=t');

    act(() => result.current.onError());
    expect(result.current.failed).toBe(false);
    act(() => { vi.advanceTimersByTime(99); });
    expect(result.current.src).toBe('/api/v1/files/7/thumbnail?token=t');
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.src).toBe('/api/v1/files/7/thumbnail?token=t&retry=1');

    act(() => result.current.onError());
    act(() => { vi.advanceTimersByTime(200); });
    expect(result.current.src).toBe('/api/v1/files/7/thumbnail?token=t&retry=2');

    act(() => result.current.onError());
    expect(result.current.failed).toBe(true);
  });

  it('ignores a second error while a retry is waiting', () => {
    const { result } = renderHook(() => useRetryingImage('/x', [100]));
    act(() => { result.current.onError(); result.current.onError(); });
    act(() => { vi.advanceTimersByTime(100); });
    expect(result.current.src).toBe('/x?retry=1');
    expect(result.current.failed).toBe(false);
  });

  it('starts over for a new image', () => {
    const { result, rerender } = renderHook(({ src }) => useRetryingImage(src, [10]), {
      initialProps: { src: '/a' },
    });
    act(() => result.current.onError());
    act(() => { vi.advanceTimersByTime(10); });
    act(() => result.current.onError());
    expect(result.current.failed).toBe(true);
    rerender({ src: '/b' });
    expect(result.current.failed).toBe(false);
    expect(result.current.src).toBe('/b');
  });
});
