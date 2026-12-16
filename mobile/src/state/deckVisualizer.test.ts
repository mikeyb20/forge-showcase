import { afterEach, describe, expect, test, vi } from 'vitest';
import { darkenHex, mixHex } from '@forge/sdk';
import {
  BAR_FALL_PER_SEC,
  DEFAULT_DECK_MODE,
  barGradient,
  createDeckFrameLoop,
  deckFrameIntervalMs,
  extrapolatePosition,
  formatDeckClock,
  idleShimmer,
  isSettled,
  nextDeckMode,
  packDeckFrame,
  parseDeckMode,
  stepLevels,
  stepPeaks,
  syncAnchor,
  upsampleBands,
  MAX_EXTRAPOLATION_SEC,
} from './deckVisualizer.ts';

describe('deck mode', () => {
  test('parses known modes and falls back to the default', () => {
    expect(parseDeckMode('ring')).toBe('ring');
    expect(parseDeckMode('bars')).toBe('bars');
    expect(parseDeckMode('waterfall')).toBe(DEFAULT_DECK_MODE);
    expect(parseDeckMode(null)).toBe(DEFAULT_DECK_MODE);
  });
  test('cycles bars → ring → bars', () => {
    expect(nextDeckMode('bars')).toBe('ring');
    expect(nextDeckMode('ring')).toBe('bars');
  });
  test('reduced motion runs a calmer frame rate', () => {
    expect(deckFrameIntervalMs(false)).toBeCloseTo(33.3, 0);
    expect(deckFrameIntervalMs(true)).toBeGreaterThan(deckFrameIntervalMs(false) * 2);
  });
});

describe('upsampleBands', () => {
  test('16 bands → 32 bars keeps the endpoints and interpolates between', () => {
    const bands = Float32Array.from({ length: 16 }, (_, i) => i / 15);
    const bars = upsampleBands(bands, 32);
    expect(bars).toHaveLength(32);
    expect(bars[0]).toBeCloseTo(0);
    expect(bars[31]).toBeCloseTo(1);
    for (let i = 1; i < 32; i++) expect(bars[i]!).toBeGreaterThanOrEqual(bars[i - 1]!);
    // Bar 1 sits at band position 15/31 ≈ 0.48: between band 0 and band 1.
    expect(bars[1]).toBeCloseTo((15 / 31) / 15, 5);
  });
  test('reuses the output buffer and clamps out-of-range values', () => {
    const out = new Float32Array(4);
    const res = upsampleBands([2, -1], 4, out);
    expect(res).toBe(out);
    expect(Array.from(res).every((v) => v >= 0 && v <= 1)).toBe(true);
    expect(res[0]).toBe(1);
    expect(res[3]).toBe(0);
  });
  test('empty and single-band input', () => {
    expect(Array.from(upsampleBands([], 3))).toEqual([0, 0, 0]);
    expect(Array.from(upsampleBands([0.5], 3))).toEqual([0.5, 0.5, 0.5]);
  });
});

describe('bar and peak fall', () => {
  test('bars rise instantly and fall at the fall rate', () => {
    const lv = new Float32Array([0, 0.9]);
    stepLevels(lv, [0.8, 0], 0.1);
    expect(lv[0]).toBeCloseTo(0.8);
    expect(lv[1]).toBeCloseTo(0.9 - BAR_FALL_PER_SEC * 0.1);
    stepLevels(lv, [0, 0], 10);
    expect(Array.from(lv)).toEqual([0, 0]);
  });
  test('peaks hang above the bars and fall slower', () => {
    const lv = new Float32Array([1]);
    const pk = new Float32Array([0]);
    stepPeaks(pk, lv, 0.033);
    expect(pk[0]).toBe(1);
    stepLevels(lv, [0], 0.2);
    stepPeaks(pk, lv, 0.2, 0.5);
    expect(lv[0]).toBeCloseTo(1 - BAR_FALL_PER_SEC * 0.2);
    expect(pk[0]).toBeCloseTo(0.9);
    expect(pk[0]!).toBeGreaterThan(lv[0]!);
  });
  test('a paused deck settles to zero and reports it', () => {
    const lv = new Float32Array([0.7, 0.2]);
    const pk = new Float32Array([0.9, 0.3]);
    expect(isSettled(lv, pk)).toBe(false);
    for (let i = 0; i < 200 && !isSettled(lv, pk); i++) {
      stepLevels(lv, [0, 0], 1 / 30);
      stepPeaks(pk, lv, 1 / 30);
    }
    expect(isSettled(lv, pk)).toBe(true);
  });
  test('idle shimmer stays low', () => {
    const s = idleShimmer(32, 1.5);
    expect(Math.max(...s)).toBeLessThanOrEqual(0.1 + 1e-6);
    expect(Math.min(...s)).toBeGreaterThanOrEqual(0.02 - 1e-6);
  });
});

describe('position extrapolation', () => {
  test('extrapolates from the last report while playing', () => {
    const a = syncAnchor(null, 10, true, 1000);
    expect(extrapolatePosition(a, 1000)).toBe(10);
    expect(extrapolatePosition(a, 1250)).toBeCloseTo(10.25);
  });
  test('holds still while paused', () => {
    const a = syncAnchor(null, 10, false, 1000);
    expect(extrapolatePosition(a, 5000)).toBe(10);
  });
  test('the same report keeps the anchor; a new report or seek resyncs', () => {
    const a = syncAnchor(null, 10, true, 1000);
    expect(syncAnchor(a, 10, true, 1200)).toBe(a);
    const b = syncAnchor(a, 10.25, true, 1250);
    expect(b).not.toBe(a);
    expect(extrapolatePosition(b, 1350)).toBeCloseTo(10.35);
    const seek = syncAnchor(b, 95, true, 1400);
    expect(extrapolatePosition(seek, 1500)).toBeCloseTo(95.1);
  });
  test('pausing re-anchors so the paused position is the reported one', () => {
    const a = syncAnchor(null, 10, true, 1000);
    const p = syncAnchor(a, 10, false, 1300);
    expect(p).not.toBe(a);
    expect(extrapolatePosition(p, 9000)).toBe(10);
  });
  test('caps the lead past a stalled report and clamps to duration', () => {
    const a = syncAnchor(null, 10, true, 0);
    expect(extrapolatePosition(a, 60_000)).toBe(10 + MAX_EXTRAPOLATION_SEC);
    expect(extrapolatePosition(a, 500, 10.2)).toBe(10.2);
  });
  test('bad reported times start from zero', () => {
    expect(syncAnchor(null, Number.NaN, true, 0).time).toBe(0);
    expect(syncAnchor(null, -3, true, 0).time).toBe(0);
  });
});

describe('formatting and colours', () => {
  test('deck clock', () => {
    expect(formatDeckClock(0)).toBe('00:00');
    expect(formatDeckClock(65.9)).toBe('01:05');
    expect(formatDeckClock(3725)).toBe('1:02:05');
    expect(formatDeckClock(Number.NaN)).toBe('00:00');
  });
  test('darken and mix (shared @forge/sdk helpers the deck uses)', () => {
    // #rgba theme values: the old local copy parsed "f00f" as one number.
    expect(mixHex('#f00f', '#f00', 0.5)).toBe('#ff0000');
    expect(darkenHex('#ffffff', 0.5)).toBe('#808080');
    expect(darkenHex('#123456', 0)).toBe('#123456');
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mixHex('#ff0000', '#0000ff', 1)).toBe('#0000ff');
  });
  test('bar gradient sweeps a → b', () => {
    const g = barGradient('#000000', '#ffffff', 3);
    expect(g).toEqual(['#000000', '#808080', '#ffffff']);
  });
});

describe('createDeckFrameLoop', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(interval = 1000 / 30, frames = Infinity) {
    vi.useFakeTimers();
    let clock = 0;
    const ticks: Array<[number, number]> = [];
    const loop = createDeckFrameLoop({
      interval: () => interval,
      now: () => clock,
      tick: (t, dt) => {
        ticks.push([t, dt]);
        return ticks.length < frames;
      },
    });
    const advance = (ms: number) => {
      // Step the fake clock in display-frame sized slices, like a 120 Hz screen.
      for (let done = 0; done < ms; done += 1000 / 120) {
        clock += 1000 / 120;
        vi.advanceTimersByTime(1000 / 120);
      }
    };
    return { loop, ticks, advance };
  }

  test('wakes only at the target rate, not every display frame', () => {
    const { loop, ticks, advance } = setup();
    loop.start();
    advance(1000);
    // ~30 wake-ups in a second on a 120 Hz display (a throttled rAF loop would wake 120 times).
    expect(ticks.length).toBeGreaterThanOrEqual(28);
    expect(ticks.length).toBeLessThanOrEqual(31);
    for (const [, dt] of ticks) expect(dt).toBeGreaterThan(0.025);
    loop.stop();
  });

  test('stops itself when a tick reports nothing left to animate', () => {
    const { loop, ticks, advance } = setup(1000 / 30, 3);
    loop.start();
    advance(1000);
    expect(ticks).toHaveLength(3);
    expect(loop.running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('stop cancels the pending tick and start is idempotent', () => {
    const { loop, ticks, advance } = setup();
    loop.start();
    loop.start();
    advance(100);
    const n = ticks.length;
    expect(n).toBe(3);
    loop.stop();
    advance(500);
    expect(ticks.length).toBe(n);
    expect(vi.getTimerCount()).toBe(0);
    loop.start();
    advance(100);
    expect(ticks.length).toBe(n + 3);
    loop.stop();
  });

  test('caps dt after a long gap', () => {
    vi.useFakeTimers();
    let clock = 0;
    const dts: number[] = [];
    const loop = createDeckFrameLoop({
      interval: () => 10,
      now: () => clock,
      tick: (_t, dt) => {
        dts.push(dt);
        return false;
      },
    });
    loop.start();
    clock = 5000;
    vi.advanceTimersByTime(10);
    expect(dts).toEqual([0.25]);
  });
});

describe('packDeckFrame', () => {
  test('packs levels then peaks into one fresh array', () => {
    const lvl = new Float32Array([0.5, 0.25]);
    const peak = new Float32Array([0.75, 1]);
    const a = packDeckFrame(lvl, peak);
    expect(a).toEqual([0.5, 0.25, 0.75, 1]);
    expect(Array.isArray(a)).toBe(true);
    // A new array each call: the worklets runtime caches copies by identity.
    expect(packDeckFrame(lvl, peak)).not.toBe(a);
  });
});
