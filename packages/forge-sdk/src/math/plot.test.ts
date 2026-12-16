import { describe, expect, it } from 'vitest';
import { compileFunction } from './compile';
import {
  DEFAULT_PLOT_WINDOW,
  functionTable,
  isValidWindow,
  niceTicks,
  panWindow,
  sampleFunction,
  sampleParametric,
  samplePolar,
  zoomWindow,
  type PlotSegment,
} from './plot';

function fn(src: string, variable = 'x') {
  const r = compileFunction(src, { variable });
  if (!r.ok) throw new Error(src);
  return r.value;
}

const W = DEFAULT_PLOT_WINDOW;

// Largest vertical step drawn inside any segment, in window heights.
function maxStep(segs: PlotSegment[]): number {
  let m = 0;
  for (const s of segs) for (let i = 3; i < s.length; i += 2) m = Math.max(m, Math.abs(s[i]! - s[i - 2]!));
  return m / (W.yMax - W.yMin);
}

describe('sampleFunction (AC-93, AC-95)', () => {
  it('a smooth function is one segment covering the window', () => {
    const segs = sampleFunction(fn('sin(x)'), W);
    expect(segs).toHaveLength(1);
    const s = segs[0]!;
    expect(s[0]).toBe(-10);
    expect(s[s.length - 2]).toBe(10);
    expect(maxStep(segs)).toBeLessThan(0.02);
  });

  it('1/x breaks at 0: two segments, no vertical line joining them', () => {
    const segs = sampleFunction(fn('1/x'), W);
    expect(segs.length).toBe(2);
    const left = segs[0]!;
    const right = segs[1]!;
    expect(left[left.length - 2]).toBeLessThan(0);
    expect(right[0]).toBeGreaterThan(0);
    expect(left[left.length - 1]).toBeLessThan(-10); // ran off the bottom before the break
    expect(right[1]).toBeGreaterThan(10);
  });

  it('tan x breaks at every pole in the window', () => {
    const segs = sampleFunction(fn('tan(x)'), W);
    // Poles at ±π/2, ±3π/2, ±5π/2 (6 inside [-10, 10]) -> 7 pieces.
    expect(segs.length).toBe(7);
    for (const s of segs) {
      for (let i = 3; i < s.length; i += 2) {
        const jump = Math.abs(s[i]! - s[i - 2]!);
        const crossesAxis = Math.sign(s[i]!) !== Math.sign(s[i - 2]!);
        expect(crossesAxis && jump > 20).toBe(false);
      }
    }
  });

  it('domain gaps: sqrt(x) starts at 0, ln(x) only right of 0', () => {
    const sq = sampleFunction(fn('sqrt(x)'), W);
    expect(sq).toHaveLength(1);
    expect(sq[0]![0]).toBeLessThan(0.01);
    expect(sq[0]![0]).toBeGreaterThanOrEqual(0);
    const ln = sampleFunction(fn('ln(x)'), W);
    expect(ln).toHaveLength(1);
    expect(ln[0]![0]).toBeGreaterThan(0);
  });

  it('a jump function (floor) stays drawable and steep curves get refined', () => {
    expect(sampleFunction(fn('floor(x)'), W).length).toBeGreaterThanOrEqual(1);
    const steep = sampleFunction(fn('x^9'), { xMin: -1.5, xMax: 1.5, yMin: -10, yMax: 10 }, { samples: 50 });
    expect(steep[0]!.length / 2).toBeGreaterThan(50); // extra points were added
  });

  it('nothing to draw for an all-NaN function', () => {
    expect(sampleFunction(fn('sqrt(-1-x^2)'), W)).toEqual([]);
  });
});

describe('parametric and polar (AC-99)', () => {
  it('a unit circle closes on itself', () => {
    const segs = sampleParametric(fn('cos(t)', 't'), fn('sin(t)', 't'), 0, 2 * Math.PI);
    expect(segs).toHaveLength(1);
    const s = segs[0]!;
    expect(s[0]).toBeCloseTo(1, 12);
    expect(s[s.length - 2]).toBeCloseTo(1, 12);
    for (let i = 0; i < s.length; i += 2) expect(Math.hypot(s[i]!, s[i + 1]!)).toBeCloseTo(1, 12);
  });

  it('a polar rose r = cos(3θ) stays within radius 1 and passes the origin', () => {
    const segs = samplePolar(fn('cos(3θ)', 'θ'), 0, Math.PI);
    const s = segs[0]!;
    let minR = Infinity;
    for (let i = 0; i < s.length; i += 2) {
      const r = Math.hypot(s[i]!, s[i + 1]!);
      expect(r).toBeLessThanOrEqual(1 + 1e-12);
      minR = Math.min(minR, r);
    }
    expect(minR).toBeLessThan(0.01);
  });

  it('polar in degrees', () => {
    const s = samplePolar(fn('1', 'θ'), 0, 90, { deg: true, samples: 3 })[0]!;
    expect(s[2]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(s[4]).toBeCloseTo(0, 12);
    expect(s[5]).toBeCloseTo(1, 12);
  });

  it('breaks at non-finite points', () => {
    const segs = sampleParametric(fn('t', 't'), fn('1/t', 't'), -1, 1, { samples: 201 });
    expect(segs.length).toBe(2);
  });
});

describe('window arithmetic and ticks (AC-94)', () => {
  it('zoom keeps the anchor point fixed; pan moves by graph units', () => {
    expect(zoomWindow(W, 0.5)).toEqual({ xMin: -5, xMax: 5, yMin: -5, yMax: 5 });
    expect(zoomWindow(W, 2, 10, 10)).toEqual({ xMin: -30, xMax: 10, yMin: -30, yMax: 10 });
    expect(panWindow(W, 1, -2)).toEqual({ xMin: -9, xMax: 11, yMin: -12, yMax: 8 });
  });

  it('validates typed windows', () => {
    expect(isValidWindow(W)).toBe(true);
    expect(isValidWindow({ ...W, xMin: 5, xMax: 5 })).toBe(false);
    expect(isValidWindow({ ...W, yMax: NaN })).toBe(false);
    expect(isValidWindow({ ...W, xMin: 3, xMax: 1 })).toBe(false);
  });

  it('nice ticks are 1, 2 or 5 times a power of ten', () => {
    expect(niceTicks(-10, 10, 10)).toEqual({ step: 2, ticks: [-10, -8, -6, -4, -2, 0, 2, 4, 6, 8, 10] });
    expect(niceTicks(0, 1, 5).step).toBeCloseTo(0.2, 15);
    expect(niceTicks(-0.3, 0.3, 6).ticks).toContain(0);
    expect(niceTicks(0, 1000, 4).step).toBe(200);
  });
});

describe('table view (AC-98)', () => {
  it('lists x from a start by a step, with each function', () => {
    const rows = functionTable([fn('x^2'), fn('1/x')], -0.2, 0.1, 5);
    expect(rows.map((r) => r.x)).toEqual([-0.2, -0.1, 0, 0.1, 0.2]);
    expect(rows[3]!.ys[0]).toBeCloseTo(0.01, 15);
    expect(rows[2]!.ys[1]).toBe(Infinity);
  });
});
