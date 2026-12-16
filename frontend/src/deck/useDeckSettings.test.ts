import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DECK_SETTINGS_KEY } from './settings.ts';
import { DECK_SAVE_DEBOUNCE_MS, useDeckSettings } from './useDeckSettings.ts';

describe('useDeckSettings', () => {
  let setItem: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    setItem = vi.spyOn(Storage.prototype, 'setItem');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const saved = () => JSON.parse(localStorage.getItem(DECK_SETTINGS_KEY) ?? 'null');

  it('updates state at once but writes storage once after the slider settles', () => {
    const { result } = renderHook(() => useDeckSettings());
    act(() => {
      for (let i = 0; i < 20; i++) result.current[1]({ sensitivity: 0.5 + i * 0.05 });
    });
    expect(result.current[0].sensitivity).toBeCloseTo(1.45);
    expect(setItem).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(DECK_SAVE_DEBOUNCE_MS - 1);
    });
    expect(setItem).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(saved().sensitivity).toBeCloseTo(1.45);
  });

  it('flushes a pending write on unmount', () => {
    const { result, unmount } = renderHook(() => useDeckSettings());
    act(() => result.current[1]({ mode: 'ring' }));
    expect(saved()).toBeNull();
    unmount();
    expect(saved().mode).toBe('ring');
    // Nothing left to fire later.
    act(() => {
      vi.runAllTimers();
    });
    expect(setItem).toHaveBeenCalledTimes(1);
  });

  it('flushes a pending write on pagehide', () => {
    const { result } = renderHook(() => useDeckSettings());
    act(() => result.current[1]({ shade: true }));
    window.dispatchEvent(new Event('pagehide'));
    expect(saved().shade).toBe(true);
  });
});
