// M-41 (F-39, AC-235 to AC-240, D-72): differential equations. odesolve by adaptive RK45
// (Dormand–Prince), slope fields, solution curves, the ODE tool and named errors. Reference
// values are closed forms or SciPy 1.18.1 solve_ivp (DOP853, rtol 1e-13, atol 1e-14), hard-coded.

import { describe, expect, it } from 'vitest';
import { calculate } from './calculate';
import { createMathSession, evaluateMath } from './evaluate';
import { compileEntry, freeNames, splitOde } from './graph2';
import { compileGraph, createGraphState, entryExtras, sampleCurve, sendOdeToGraph, syncSliders, setSlider, type GraphState } from './graphState';
import { odeAt, rk45, slopeField, solutionCurve } from './ode';
import { runOde } from './tools';

const session = createMathSession();
const win = { xMin: -5, xMax: 5, yMin: -5, yMax: 5 };

function num(text: string): number {
  const r = evaluateMath(text, { session });
  if (!r.ok) throw new Error(`${text}: ${r.error.message}`);
  if (typeof r.value !== 'number') throw new Error(`${text}: not a number`);
  return r.value;
}

function list(text: string): number[] {
  const r = evaluateMath(text, { session });
  if (!r.ok) throw new Error(`${text}: ${r.error.message}`);
  if (typeof r.value !== 'object' || r.value.kind !== 'list') throw new Error(`${text}: not a list`);
  return r.value.items.map((v) => v as number);
}

const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(1, Math.abs(b));

function withEntries(...texts: string[]): GraphState {
  const g = createGraphState();
  texts.forEach((t, k) => (g.entries[k] = { text: t, textY: '', visible: true }));
  return g;
}

describe('AC-235 odesolve one line', () => {
  it('AC-235 odesolve(f, x, y, x0, y0, x1) gives y(x1)', () => {
    expect(rel(num('odesolve(y, x, y, 0, 1, 1)'), Math.E)).toBeLessThan(1e-8);
  });
  it('AC-235 a system with lists: the harmonic oscillator at pi', () => {
    const [y, v] = list('odesolve([v, -y], t, [y, v], 0, [1, 0], pi)');
    expect(Math.abs(y! + 1)).toBeLessThan(1e-8);
    expect(Math.abs(v!)).toBeLessThan(1e-8);
  });
  it('AC-235 integrates backwards when x1 < x0', () => {
    expect(rel(num('odesolve(x y, x, y, 0, 1, -2)'), Math.exp(2))).toBeLessThan(1e-8);
  });
  it('AC-235 uses session variables and works through calculate()', () => {
    const r = calculate('odesolve(-k y, x, y, 0, 2, 3)', { session: { ...session, vars: { k: 0.5 } } });
    expect(r.ok).toBe(true);
    if (r.ok && r.value.kind === 'number') expect(rel(r.value.value, 2 * Math.exp(-1.5))).toBeLessThan(1e-8);
  });
  it('AC-235 rejects wrong argument shapes with a clear message', () => {
    const bad = (t: string) => {
      const r = evaluateMath(t, { session });
      expect(r.ok).toBe(false);
      return r.ok ? '' : r.error.message;
    };
    expect(bad('odesolve(y, x, y, 0, 1)')).toMatch(/6 arguments/);
    expect(bad('odesolve([v, -y], t, [y, v], 0, 1, pi)')).toMatch(/2 starting values/);
    expect(bad('odesolve(y, x, x, 0, 1, 1)')).toMatch(/different names/);
    expect(bad('odesolve([1, 2, 3], x, y, 0, 1, 1)')).toMatch(/a number/);
  });
  it('AC-235 the unknowns are not slider names', () => {
    expect(freeNames('odesolve([v, -k y], t, [y, v], 0, [1, 0], x)', ['x'], session)).toEqual(['k']);
  });
});

describe('AC-236 accuracy', () => {
  it('AC-236 closed forms within 1e-8 relative', () => {
    expect(rel(num('odesolve(y (1 - y), x, y, 0, 0.1, 5)'), 1 / (1 + 9 * Math.exp(-5)))).toBeLessThan(1e-8); // logistic
    expect(rel(num('odesolve(2x, x, y, 1, 0, 4)'), 15)).toBeLessThan(1e-8);
    expect(rel(num('odesolve(-y + sin(x), x, y, 0, 0, 10)'), 0.5 * (Math.sin(10) - Math.cos(10) + Math.exp(-10)))).toBeLessThan(1e-8);
  });
  it('AC-236 matches SciPy solve_ivp (DOP853) within 1e-8', () => {
    // scipy: van der Pol mu = 1, [2, 0], t = 10
    const vdp = list('odesolve([v, (1 - y^2) v - y], t, [y, v], 0, [2, 0], 10)');
    expect(rel(vdp[0]!, -2.0083407825797073)).toBeLessThan(1e-8);
    expect(Math.abs(vdp[1]! - 0.03290706586331391)).toBeLessThan(1e-8);
    // scipy: Lorenz sigma 10, rho 28, beta 8/3 from [1, 1, 1] to t = 1
    const lz = list('odesolve([10(b - a), a(28 - c) - b, a b - 8/3 c], t, [a, b, c], 0, [1, 1, 1], 1)');
    [-9.378570010925356, -8.357033788426984, 29.362325337363725].forEach((ref, i) => expect(rel(lz[i]!, ref)).toBeLessThan(1e-8));
    expect(rel(num('odesolve(sin(x y), x, y, 0, 1, 3)'), 1.233377004837018)).toBeLessThan(1e-8);
    expect(rel(num('odesolve(x^2 + y^2, x, y, 0, 0, 1)'), 0.3502318443167559)).toBeLessThan(1e-8);
  });
  it('AC-236 rk45 returns every accepted step, ending exactly at x1', () => {
    const s = rk45((_t, y) => [y[0]!], 0, [1], 2);
    expect(s.t[0]).toBe(0);
    expect(s.t[s.t.length - 1]).toBe(2);
    expect(s.t.length).toBeGreaterThan(5);
    expect(odeAt((_t, y) => [y[0]!], 0, [1], 0)).toEqual([1]);
  });
});

describe('AC-237 slope fields', () => {
  it("AC-237 y' = … and dy/dx = … are slope-field entries", () => {
    expect(splitOde("y' = x - y")).toEqual({ rhs: 'x - y', starts: '' });
    expect(splitOde('dy/dx = x y; (0, 1), (0, -1)')).toEqual({ rhs: 'x y', starts: '(0, 1), (0, -1)' });
    expect(splitOde('y = x')).toBeNull();
    const r = compileEntry("y' = x - y", session);
    expect(r.ok && r.value.kind).toBe('slopefield');
  });
  it('AC-237 each mark has the slope f(x, y) and one length on screen', () => {
    const segs = slopeField((x, y) => x - y, win, { nx: 10, aspect: 1 });
    expect(segs.length).toBe(100);
    const lens = segs.map(([x1, y1, x2, y2]) => {
      const mx = (x1! + x2!) / 2;
      const my = (y1! + y2!) / 2;
      expect(Math.abs((y2! - y1!) / (x2! - x1!) - (mx - my))).toBeLessThan(1e-9);
      return Math.hypot(x2! - x1!, y2! - y1!);
    });
    expect(Math.max(...lens) - Math.min(...lens)).toBeLessThan(1e-9);
  });
  it('AC-237 undefined slopes leave gaps and infinite ones stand upright', () => {
    const segs = slopeField((x, y) => (x === 0.5 ? Infinity : Math.sqrt(y)), { xMin: 0, xMax: 2, yMin: -1, yMax: 1 }, { nx: 2, ny: 2, aspect: 1 });
    // x = 0.5 stands upright in both rows; at x = 1.5 the y < 0 row is a gap
    expect(segs.length).toBe(3);
    expect(segs[0]![0]).toBe(segs[0]![2]);
  });
  it('AC-237 the field follows a slider', () => {
    let g = syncSliders(withEntries("y' = a y"), session);
    expect(g.sliders?.map((s) => s.name)).toEqual(['a']);
    g = setSlider(g, 'a', { value: 2 });
    const c = compileGraph({ ...g, window: win }, session);
    const ex = entryExtras({ ...g, window: win }, c[0]!, 500, session, 1);
    const [x1, y1, x2, y2] = ex.field![0]!;
    const my = (y1! + y2!) / 2;
    expect((y2! - y1!) / (x2! - x1!)).toBeCloseTo(2 * my, 9);
  });
});

describe('AC-238 solution through a point', () => {
  it('AC-238 draws the solution both ways from (x0, y0)', () => {
    const g = { ...withEntries("y' = y; (0, 1)"), window: { xMin: -3, xMax: 1, yMin: -1, yMax: 4 } };
    const c = compileGraph(g, session);
    const segs = sampleCurve(g, c[0]!, 500, session);
    expect(segs.length).toBe(1);
    const s = segs[0]!;
    expect(s[0]).toBe(-3);
    expect(s[s.length - 2]).toBe(1);
    for (let k = 0; k < s.length; k += 2) expect(rel(s[k + 1]!, Math.exp(s[k]!))).toBeLessThan(1e-6);
    const ex = entryExtras(g, c[0]!, 500, session);
    expect(ex.points).toEqual({ xs: [0], ys: [1] });
  });
  it('AC-238 stops cleanly at a blow-up or a singular point', () => {
    // y' = y^2, y(0) = 1: y = 1/(1 - x) blows up at x = 1
    const seg = solutionCurve((_x, y) => y * y, 0, 1, win);
    const xs = seg.filter((_, k) => k % 2 === 0);
    expect(Math.min(...xs)).toBe(-5);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(seg.every(Number.isFinite)).toBe(true);
    // y' = sqrt(y) from y = -1 is undefined at once: just the start
    expect(solutionCurve((_x, y) => Math.sqrt(y), 0, -1, win)).toEqual([0, -1]);
  });
  it('AC-238 several starts give several curves; bad starts are named', () => {
    const g = { ...withEntries("y' = -x/y; (0, 2), (0, 3)"), window: win };
    expect(sampleCurve(g, compileGraph(g, session)[0]!, 300, session).length).toBe(2);
    const bad = compileEntry("y' = x; 1, 2", session);
    expect(bad.ok).toBe(false);
  });
});

describe('AC-239 Tools → ODE', () => {
  it('AC-239 gives a table and the graph entry', () => {
    const r = runOde("y' = y", '0', '1', '1', '4', session);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.rows.map((x) => x.label)).toEqual(['y(0)', 'y(0.25)', 'y(0.5)', 'y(0.75)', 'y(1)']);
    expect(rel(r.data!.ys[4]!, Math.E)).toBeLessThan(1e-8);
    expect(r.data!.entry).toBe("y' = y; (0, 1)");
    const shape = compileEntry(r.data!.entry, session);
    expect(shape.ok && shape.value.kind).toBe('slopefield');
  });
  it('AC-239 send to graph puts the entry in a free slot and fits the window', () => {
    const r = runOde('x y', '0', '1', '2', '', session);
    if (!r.ok) throw new Error(r.error);
    const g = sendOdeToGraph(withEntries('sin(x)'), r.data!.entry, r.data!.xs, r.data!.ys);
    expect(g.entries[1]!.text).toBe("y' = x y; (0, 1)");
    expect(g.window.xMin).toBeLessThan(0);
    expect(g.window.yMax).toBeGreaterThan(Math.exp(2));
  });
  it('AC-239 field errors are named', () => {
    const e = (r: ReturnType<typeof runOde>) => (r.ok ? '' : r.error);
    expect(e(runOde('', '0', '1', '1', '', session))).toMatch(/f\(x, y\)/);
    expect(e(runOde('y', '0', '1', '0', '', session))).toMatch(/differ/);
    expect(e(runOde('y', '0', '1', '1', '0.5', session))).toMatch(/Steps/);
  });
});

describe('AC-240 named errors', () => {
  const err = (t: string) => {
    const r = evaluateMath(t, { session });
    return r.ok ? null : r.error;
  };
  it('AC-240 blow-up', () => {
    expect(err('odesolve(y^2, x, y, 0, 1, 2)')).toMatchObject({ kind: 'Domain', message: 'The solution blows up near x = 1' });
  });
  it('AC-240 stiff or singular: the step size became too small', () => {
    expect(err('odesolve(1/(x - 1), x, y, 0, 0, 2)')?.message).toMatch(/step size became too small near x = 1/);
  });
  it('AC-240 the step budget', () => {
    const e = err('odesolve(-1e7 (y - cos(x)), x, y, 0, 0, 10)');
    expect(e?.kind).toBe('TooLong');
    expect(e?.message).toMatch(/more than 50000 steps.*stiff/);
  });
  it('AC-240 undefined from the start', () => {
    expect(err('odesolve(sqrt(y), x, y, 0, -1, 1)')?.message).toMatch(/undefined near x = 0/);
  });
  it('AC-240 a slope field with five solution curves draws in under 100 ms (best of 5)', () => {
    const g = { ...withEntries("y' = sin(x y); (0, 1), (0, 2), (0, -1), (1, 0), (-2, 3)"), window: win };
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      const c = compileGraph(g, session);
      sampleCurve(g, c[0]!, 1000, session);
      entryExtras(g, c[0]!, 1000, session);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(100);
  });
});
