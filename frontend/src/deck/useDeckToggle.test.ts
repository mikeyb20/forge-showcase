import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DECK_SETTINGS_KEY, EQ_PRESETS } from './settings.ts';
import { isIOSWebKit, useDeckToggle } from './useDeckToggle.ts';

/** Counts AudioContexts made and whether each was made inside a gesture handler. */
function installFakeAudioContext() {
  const made: Array<{ inGesture: boolean }> = [];
  let inGesture = false;
  class FakeCtx extends EventTarget {
    state: AudioContextState = 'running';
    sampleRate = 48000;
    destination = { connect() {} };
    constructor() {
      super();
      made.push({ inGesture });
    }
    resume = vi.fn(() => Promise.resolve());
    close = vi.fn(() => Promise.resolve());
    createAnalyser() {
      return { connect() {}, fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 1024 };
    }
    createBiquadFilter() {
      return { connect() {}, type: '', frequency: { value: 0 }, gain: { value: 0 }, Q: { value: 0 } };
    }
    createMediaElementSource() {
      return { connect() {} };
    }
  }
  vi.stubGlobal('AudioContext', FakeCtx);
  const gesture = (fn: () => void) => {
    inGesture = true;
    try {
      fn();
    } finally {
      inGesture = false;
    }
  };
  return { made, gesture };
}

function saveEq(eq: readonly number[]) {
  localStorage.setItem(DECK_SETTINGS_KEY, JSON.stringify({ eq: [...eq] }));
}

describe('useDeckToggle', () => {
  let audio: HTMLAudioElement;

  beforeEach(() => {
    localStorage.clear();
    audio = document.createElement('audio');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('never attaches the graph from the media play event', () => {
    const { made } = installFakeAudioContext();
    saveEq(EQ_PRESETS.bass);
    renderHook(() => useDeckToggle({ current: audio }));
    audio.dispatchEvent(new Event('play'));
    expect(made).toHaveLength(0);
  });

  it('attaches for a saved non-flat EQ inside the first user gesture, once', () => {
    const { made, gesture } = installFakeAudioContext();
    saveEq(EQ_PRESETS.bass);
    renderHook(() => useDeckToggle({ current: audio }));
    gesture(() => document.dispatchEvent(new Event('pointerdown')));
    expect(made).toEqual([{ inGesture: true }]);
    gesture(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })));
    expect(made).toHaveLength(1);
  });

  it('leaves a flat EQ alone until the deck is opened', () => {
    const { made } = installFakeAudioContext();
    saveEq(EQ_PRESETS.flat);
    renderHook(() => useDeckToggle({ current: audio }));
    document.dispatchEvent(new Event('pointerdown'));
    expect(made).toHaveLength(0);
  });

  it('does not attach in the background on iOS', () => {
    const { made } = installFakeAudioContext();
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1',
    );
    saveEq(EQ_PRESETS.bass);
    renderHook(() => useDeckToggle({ current: audio }));
    document.dispatchEvent(new Event('pointerdown'));
    expect(made).toHaveLength(0);
  });

  it('attaches synchronously inside the toggle click and the D key', () => {
    const { made, gesture } = installFakeAudioContext();
    const { result } = renderHook(() => useDeckToggle({ current: audio }));
    act(() => gesture(() => result.current.toggle()));
    expect(result.current.open).toBe(true);
    expect(made).toEqual([{ inGesture: true }]);

    act(() => result.current.close());
    const other = renderHook(() => useDeckToggle({ current: document.createElement('audio') }));
    act(() => gesture(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }))));
    expect(other.result.current.open).toBe(true);
    expect(made.at(-1)).toEqual({ inGesture: true });
  });
});

describe('isIOSWebKit', () => {
  it('spots iPhone, iPad and iPadOS-as-Mac, not desktop browsers', () => {
    expect(isIOSWebKit({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 })).toBe(true);
    expect(isIOSWebKit({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5 })).toBe(true);
    expect(isIOSWebKit({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
    expect(isIOSWebKit({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    expect(isIOSWebKit({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux x86_64', maxTouchPoints: 0 })).toBe(false);
    expect(isIOSWebKit(undefined)).toBe(false);
  });
});
