import { describe, expect, it } from 'vitest';
import { compileFunction } from './compile';
import {
  areaUnder,
  bisectRoot,
  brentRoot,
  findExtrema,
  findIntersections,
  findZeros,
  goldenMin,
  slopeAt,
} from './analyse';
import { sampleFunction, DEFAULT_PLOT_WINDOW } from './plot';

function fn(src: string) {
  const r = compileFunction(src);
  if (!r.ok) throw new Error(src);
  return r.value;
}

const xs = (pts: { x: number }[]) => pts.map((p) => p.x);

describe('root finders', () => {
  it('Brent and bisection agree on sqrt(2)', () => {
    const f = fn('x^2 - 2');
    expect(brentRoot(f, 0, 2)).toBeCloseTo(Math.SQRT2, 14);
    expect(bisectRoot(f, 0, 2)).toBeCloseTo(Math.SQRT2, 14);
    expect(brentRoot(f, 2, 3)).toBeNaN(); // no sign change
  });
});

describe('AC-97 analyse tools inside the window', () => {
  it('zeros of x^3 - 2x', () => {
    const z = xs(findZeros(fn('x^3 - 2x'), -10, 10));
    expect(z).toHaveLength(3);
    expect(z[0]).toBeCloseTo(-Math.SQRT2, 12);
    expect(z[1]).toBeCloseTo(0, 12);
    expect(z[2]).toBeCloseTo(Math.SQRT2, 12);
  });

  it('a pole is not a zero; a touching zero is found', () => {
    expect(findZeros(fn('1/x'), -10, 10)).toEqual([]);
    expect(findZeros(fn('tan(x)'), -2, 2).map((p) => p.x)).toHaveLength(1);
    const touch = xs(findZeros(fn('(x-1)^2'), -10, 10));
    expect(touch).toHaveLength(1);
    expect(touch[0]).toBeCloseTo(1, 5);
  });

  it('zeros of sin x in [-10, 10] are the multiples of π', () => {
    const z = xs(findZeros(fn('sin(x)'), -10, 10));
    expect(z).toHaveLength(7);
    z.forEach((x, k) => expect(x).toBeCloseTo((k - 3) * Math.PI, 12));
  });

  it('minimum and maximum of x^3 - 2x', () => {
    const c = Math.sqrt(2 / 3);
    const min = findExtrema(fn('x^3 - 2x'), -10, 10, 'min');
    const max = findExtrema(fn('x^3 - 2x'), -10, 10, 'max');
    expect(min).toHaveLength(1);
    expect(max).toHaveLength(1);
    expect(min[0]!.x).toBeCloseTo(c, 6);
    expect(min[0]!.y).toBeCloseTo(c ** 3 - 2 * c, 12);
    expect(max[0]!.x).toBeCloseTo(-c, 6);
    expect(goldenMin(fn('(x-3)^2 + 1'), 0, 10).x).toBeCloseTo(3, 6);
  });

  it('intersection of two curves', () => {
    const pts = findIntersections(fn('x^2'), fn('x + 2'), -10, 10);
    expect(xs(pts)).toHaveLength(2);
    expect(pts[0]!.x).toBeCloseTo(-1, 12);
    expect(pts[0]!.y).toBeCloseTo(1, 12);
    expect(pts[1]!.x).toBeCloseTo(2, 12);
    expect(pts[1]!.y).toBeCloseTo(4, 12);
  });

  it('slope at a point', () => {
    expect(slopeAt(fn('x^3'), 2)).toBeCloseTo(12, 8);
    expect(slopeAt(fn('sin(x)'), 0)).toBeCloseTo(1, 9);
    expect(slopeAt(fn('exp(x)'), 5)).toBeCloseTo(Math.exp(5), 6);
  });

  it('area under the curve', () => {
    expect(areaUnder(fn('x^2'), 0, 3)).toBeCloseTo(9, 10);
    expect(areaUnder(fn('sin(x)'), 0, Math.PI)).toBeCloseTo(2, 10);
    expect(areaUnder(fn('sin(x)'), Math.PI, 0)).toBeCloseTo(-2, 10);
    expect(areaUnder(fn('exp(-x^2)'), -10, 10)).toBeCloseTo(Math.sqrt(Math.PI), 10);
    expect(areaUnder(fn('1/x'), -1, 1)).toBeNaN();
  });
});

describe('NF-14 budgets on this machine', () => {
  // Best of 5 after a warm-up: steady on a busy machine, still a real per-run budget.
  function time(run: () => void): number {
    run();
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      run();
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  }

  it('sampling 4 functions at 2,000 points each takes under 10 ms', () => {
    const fs = ['sin(x)', 'x^3 - 2x', 'exp(-x^2/4) * cos(3x)', 'sqrt(abs(x)) + ln(x^2 + 1)'].map(fn);
    const ms = time(() => {
      for (const f of fs) sampleFunction(f, DEFAULT_PLOT_WINDOW, { samples: 2000 });
    });
    expect(ms).toBeLessThan(10);
  });

  it('each analyse tool returns in under 100 ms', () => {
    const f = fn('sin(3x) + x/5');
    const g = fn('cos(x)');
    const tools: [string, () => unknown][] = [
      ['zeros', () => findZeros(f, -10, 10)],
      ['min', () => findExtrema(f, -10, 10, 'min')],
      ['max', () => findExtrema(f, -10, 10, 'max')],
      ['intersect', () => findIntersections(f, g, -10, 10)],
      ['slope', () => slopeAt(f, 1)],
      ['area', () => areaUnder(f, -10, 10)],
      ['area of a nasty integrand', () => areaUnder(fn('sin(1/x)'), 0.001, 1)],
    ];
    for (const [name, run] of tools) expect(time(run), name).toBeLessThan(100);
  });
});
