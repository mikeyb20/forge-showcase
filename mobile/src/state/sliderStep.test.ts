// M-48 (F-41, AC-281, AC-282, D-82): slider play/pause on the phone (shared SDK stepSlider).
import { describe, expect, test, vi } from 'vitest';

const { listeners } = vi.hoisted(() => ({ listeners: new Set<(s: string) => void>() }));
vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_: string, cb: (s: string) => void) => {
      listeners.add(cb);
      return { remove: () => listeners.delete(cb) };
    },
  },
}));

import { SLIDER_SWEEP_MS, createGraphState, createScientificState, syncSliders } from '@forge/sdk';
import { advancePlaying, subscribeBackground } from './sliderStep.ts';

function graphWith(text: string) {
  const g = createGraphState();
  return syncSliders({ ...g, entries: g.entries.map((e, k) => (k === 0 ? { ...e, text } : e)) }, createScientificState().session);
}

describe('phone slider play', () => {
  test('AC-281 a playing slider moves at the chosen speed and bounces off max; others stay', () => {
    const g = graphWith('a x + b'); // a and b start at 1 on −10..10
    const dirs = new Map<string, 1 | -1>();
    const one = advancePlaying(g, ['a'], dirs, 50, 1); // 50 ms of a 4 s sweep of 20 = 0.25
    expect(one.sliders!.find((s) => s.name === 'a')!.value).toBeCloseTo(1.25, 12);
    expect(one.sliders!.find((s) => s.name === 'b')!.value).toBe(1);
    let cur = one;
    for (let k = 0; k < 6; k++) cur = advancePlaying(cur, ['a'], dirs, 100, 4); // +12: past max
    expect(dirs.get('a')).toBe(-1);
    const a = cur.sliders!.find((s) => s.name === 'a')!.value;
    expect(a).toBeLessThanOrEqual(10);
    expect(a).toBeGreaterThanOrEqual(-10);
    expect(SLIDER_SWEEP_MS).toBe(4000);
  });

  test('AC-281 a name without a slider is skipped and a zero frame changes nothing', () => {
    const g = graphWith('a x');
    const dirs = new Map<string, 1 | -1>();
    expect(advancePlaying(g, ['zz'], dirs, 50, 1)).toBe(g);
    expect(advancePlaying(g, ['a'], dirs, 0, 1)).toBe(g);
  });
});

describe('phone slider play in the background', () => {
  test('AC-282 leaving the foreground stops play; coming back does not restart it', () => {
    const stop = vi.fn();
    const off = subscribeBackground(stop);
    for (const cb of listeners) cb('active');
    expect(stop).not.toHaveBeenCalled();
    for (const cb of listeners) cb('background');
    for (const cb of listeners) cb('inactive');
    expect(stop).toHaveBeenCalledTimes(2);
    off();
    expect(listeners.size).toBe(0);
  });
});
