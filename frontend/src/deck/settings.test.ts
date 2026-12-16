import { describe, expect, it } from 'vitest';
import {
  DECK_SETTINGS_KEY,
  DEFAULT_DECK_SETTINGS,
  EQ_BANDS,
  EQ_PRESETS,
  clampDb,
  cycle,
  isFlat,
  loadDeckSettings,
  matchPreset,
  parseDeckSettings,
  saveDeckSettings,
} from './settings.ts';

describe('parseDeckSettings', () => {
  it('returns defaults for junk', () => {
    expect(parseDeckSettings(null)).toEqual(DEFAULT_DECK_SETTINGS);
    expect(parseDeckSettings('nope')).toEqual(DEFAULT_DECK_SETTINGS);
  });

  it('keeps valid values and clamps or replaces bad ones field by field', () => {
    const s = parseDeckSettings({
      mode: 'ring',
      skin: 'dusk-paper',
      eq: [20, -20, 1.6, 0, 0, 0, Number.NaN],
      sensitivity: 9,
      smoothing: -1,
      barCount: 41,
      peakFall: 'fast',
      shade: true,
    });
    expect(s.mode).toBe('ring');
    expect(s.skin).toBe('dusk-paper');
    expect(s.eq).toEqual([12, -12, 2, 0, 0, 0, 0]);
    expect(s.sensitivity).toBe(2.5);
    expect(s.smoothing).toBe(0);
    expect(s.barCount).toBe(41);
    expect(s.peakFall).toBe(DEFAULT_DECK_SETTINGS.peakFall);
    expect(s.shade).toBe(true);
  });

  it('rejects unknown modes, unknown skins and wrong-length EQs', () => {
    const s = parseDeckSettings({ mode: 'laser', skin: 'neon', eq: [1, 2, 3] });
    expect(s.mode).toBe('bars');
    expect(s.skin).toBe('auto');
    expect(s.eq).toHaveLength(EQ_BANDS.length);
    expect(isFlat(s.eq)).toBe(true);
  });

  it('never hands out the shared default EQ array', () => {
    const a = parseDeckSettings(null);
    a.eq[0] = 5;
    expect(DEFAULT_DECK_SETTINGS.eq[0]).toBe(0);
  });
});

describe('load/save', () => {
  it('round-trips through storage', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    saveDeckSettings({ ...DEFAULT_DECK_SETTINGS, mode: 'ember', eq: [...EQ_PRESETS.bass] }, storage);
    expect(store.has(DECK_SETTINGS_KEY)).toBe(true);
    const back = loadDeckSettings(storage);
    expect(back.mode).toBe('ember');
    expect(matchPreset(back.eq)).toBe('bass');
  });

  it('survives corrupt JSON and throwing storage', () => {
    expect(loadDeckSettings({ getItem: () => '{oops' })).toEqual(DEFAULT_DECK_SETTINGS);
    expect(() =>
      saveDeckSettings(DEFAULT_DECK_SETTINGS, {
        setItem: () => {
          throw new Error('quota');
        },
      }),
    ).not.toThrow();
  });
});

describe('helpers', () => {
  it('clampDb rounds and clamps', () => {
    expect(clampDb(3.4)).toBe(3);
    expect(clampDb(99)).toBe(12);
    expect(clampDb(-99)).toBe(-12);
    expect(clampDb(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('matchPreset finds exact matches only', () => {
    expect(matchPreset([...EQ_PRESETS.night])).toBe('night');
    expect(matchPreset([1, 0, 0, 0, 0, 0, 0])).toBeNull();
  });

  it('every preset has one gain per band, inside the slider range', () => {
    for (const gains of Object.values(EQ_PRESETS)) {
      expect(gains).toHaveLength(EQ_BANDS.length);
      for (const g of gains) expect(clampDb(g)).toBe(g);
    }
  });

  it('cycle wraps', () => {
    expect(cycle(['a', 'b', 'c'], 'c')).toBe('a');
    expect(cycle(['a', 'b', 'c'], 'a')).toBe('b');
  });
});
