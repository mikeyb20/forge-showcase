import { describe, expect, it } from 'vitest';
import { average, logBands, mixRgba } from './spectrum.ts';

describe('logBands', () => {
  it('is all zeros with no data', () => {
    expect(Array.from(logBands(null, 48000, 4, 1))).toEqual([0, 0, 0, 0]);
  });

  it('puts a low tone in the first band and a high tone in the last', () => {
    const bins = 1024; // fftSize 2048
    const sampleRate = 48000;
    const binOf = (hz: number) => Math.round((hz / (sampleRate / 2)) * bins);
    const low = new Uint8Array(bins);
    low[binOf(50)] = 255;
    const high = new Uint8Array(bins);
    high[binOf(14000)] = 255;

    const a = logBands(low, sampleRate, 10, 1);
    expect(a[0]).toBeCloseTo(1);
    expect(Array.from(a.slice(1)).every((v) => v === 0)).toBe(true);

    const b = logBands(high, sampleRate, 10, 1);
    expect(b[9]).toBeCloseTo(1);
    expect(b[0]).toBe(0);
  });

  it('applies sensitivity and clamps to 1', () => {
    const f = new Uint8Array(1024).fill(128);
    const quiet = logBands(f, 48000, 8, 0.5);
    const loud = logBands(f, 48000, 8, 50);
    expect(quiet[3]).toBeGreaterThan(0);
    expect(quiet[3]).toBeLessThan(0.3);
    expect(loud[3]).toBe(1);
  });

  it('reuses the output buffer when the size matches', () => {
    const out = new Float32Array(6);
    expect(logBands(new Uint8Array(1024), 44100, 6, 1, out)).toBe(out);
    expect(logBands(new Uint8Array(1024), 44100, 7, 1, out)).not.toBe(out);
  });
});

describe('colour helpers', () => {
  it('mixRgba blends and clamps', () => {
    expect(mixRgba('#000000', '#ffffff', 0.5, 0.5)).toBe('rgba(128,128,128,0.5)');
    expect(mixRgba('#000000', '#ffffff', 2, 3)).toBe('rgba(255,255,255,1)');
  });

  it('average handles short input', () => {
    expect(average([1, 2, 3, 4], 2)).toBe(1.5);
    expect(average([], 3)).toBe(0);
  });
});
