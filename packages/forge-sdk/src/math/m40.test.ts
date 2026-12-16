// M-40 part 1 (F-39, AC-229 to AC-234, D-71): implicit curves, inequalities, sliders, point
// entries and their storage. Exact geometry is checked against the defining equations.

import { describe, expect, it } from 'vitest';
import { createMathSession } from './evaluate';
import { compileEntry, freeNames, implicitSegments, inequalityFill, splitRelation } from './graph2';
import {
  compileGraph,
  createGraphState,
  entryExtras,
  parseGraph,
  sampleCurve,
  serializeGraph,
  setSequenceRange,
  setSlider,
  syncSliders,
  type GraphState,
} from './graphState';

const session = createMathSession();
const win = { xMin: -10, xMax: 10, yMin: -10, yMax: 10 };

function shape(text: string) {
  const r = compileEntry(text, session);
  if (!r.ok) throw new Error(`${text}: ${r.error.message}`);
  return r.value;
}

function withEntries(...texts: string[]): GraphState {
  const g = createGraphState();
  texts.forEach((t, k) => (g.entries[k] = { text: t, textY: '', visible: true }));
  return g;
}

function pointsOf(segs: number[][]): [number, number][] {
  return segs.flatMap((s) => Array.from({ length: s.length / 2 }, (_, k) => [s[2 * k]!, s[2 * k + 1]!] as [number, number]));
}

describe('AC-229 implicit curves', () => {
  it('AC-229 splits a relation at its one top-level operator', () => {
    expect(splitRelation('x^2 + y^2 = 9')).toEqual({ lhs: 'x^2 + y^2', op: '=', rhs: '9' });
    expect(splitRelation('y ≥ sin(x)')).toEqual({ lhs: 'y', op: '>=', rhs: 'sin(x)' });
    expect(splitRelation('if(x < 0, 1, 2)')).toBeNull();
    expect(splitRelation('x == 1')).toBeNull();
    expect(() => splitRelation('1 < x < 2')).toThrow(/one/);
  });

  it('AC-229 a circle is one closed loop on the curve', () => {
    const s = shape('x^2 + y^2 = 9');
    expect(s.kind).toBe('implicit');
    if (s.kind !== 'implicit') return;
    const segs = implicitSegments(s.F, win);
    expect(segs).toHaveLength(1);
    const pts = pointsOf(segs);
    expect(pts.length).toBeGreaterThan(50);
    for (const [x, y] of pts) expect(Math.abs(Math.hypot(x, y) - 3)).toBeLessThan(1e-6);
    const line = segs[0]!;
    expect(line[0]).toBeCloseTo(line[line.length - 2]!, 12);
  });

  it('AC-229 an elliptic curve, xy = 1 and a line x = 2', () => {
    const e = shape('y^2 = x^3 - x');
    if (e.kind !== 'implicit') throw new Error('not implicit');
    for (const [x, y] of pointsOf(implicitSegments(e.F, win))) expect(Math.abs(y * y - (x ** 3 - x))).toBeLessThan(1e-7 * (1 + Math.abs(x) ** 3));
    const h = shape('xy = 1');
    if (h.kind !== 'implicit') throw new Error('not implicit');
    expect(implicitSegments(h.F, win)).toHaveLength(2);
    const v = shape('x = 2');
    if (v.kind !== 'implicit') throw new Error('not implicit');
    for (const [x] of pointsOf(implicitSegments(v.F, win))) expect(x).toBeCloseTo(2, 9);
  });

  it('AC-229 a sign change across a pole is not drawn', () => {
    const p = shape('1/x = 0');
    if (p.kind !== 'implicit') throw new Error('not implicit');
    expect(implicitSegments(p.F, win)).toEqual([]);
  });

  it('AC-229 y = f(x) and f(x) = y stay plain functions', () => {
    expect(shape('y = x^2').kind).toBe('function');
    expect(shape('2x + 1 = y').kind).toBe('function');
    expect(shape('x^2').kind).toBe('function');
  });
});

describe('AC-230 inequalities', () => {
  it('AC-230 x^2 + y^2 < 4 shades the disc (area within 2%) with a dashed edge', () => {
    const g = withEntries('x^2 + y^2 < 4');
    const [c] = compileGraph(g, session);
    const ex = entryExtras(g, c!, 1000);
    expect(ex.dashed).toBe(true);
    const area = ex.fill!.rects.reduce((t, r) => t + (r.x1 - r.x0) * (r.y1 - r.y0), 0);
    expect(Math.abs(area - 4 * Math.PI) / (4 * Math.PI)).toBeLessThan(0.02);
    for (const [x, y] of pointsOf(sampleCurve(g, c!, 1000, session))) expect(Math.hypot(x, y)).toBeCloseTo(2, 6);
  });

  it('AC-230 y >= x^2 shades above the parabola, solid edge', () => {
    const s = shape('y >= x^2');
    if (s.kind !== 'inequality') throw new Error('not an inequality');
    expect(s.yForm?.above).toBe(true);
    const fill = inequalityFill(s, win);
    expect(fill.polygons).toHaveLength(1);
    const poly = fill.polygons[0]!;
    expect(poly[poly.length - 1]).toBeGreaterThan(win.yMax);
    const g = withEntries('y >= x^2');
    expect(entryExtras(g, compileGraph(g, session)[0]!, 1000).dashed).toBe(false);
    const below = shape('x^2 > y');
    expect(below.kind === 'inequality' && below.yForm?.above).toBe(false);
  });

  it('AC-230 x < 3 shades left of the line', () => {
    const s = shape('x < 3');
    if (s.kind !== 'inequality') throw new Error('not an inequality');
    const fill = inequalityFill(s, win, { nx: 40, ny: 30 });
    expect(Math.max(...fill.rects.map((r) => r.x1))).toBeCloseTo(3, 0);
    expect(Math.min(...fill.rects.map((r) => r.x0))).toBe(-10);
  });
});

describe('AC-231 sliders', () => {
  it('AC-231 free names become sliders, in order, without x, y, constants or counters', () => {
    expect(freeNames('y = a*sin(b x) + pi', ['x', 'y'], session)).toEqual(['a', 'b']);
    expect(freeNames('sum(k*c, k, 1, 5) + x', ['x', 'y'], session)).toEqual(['c']);
    expect(freeNames('m(x + 1)', ['x', 'y'], session)).toEqual(['m']);
    expect(freeNames('(h, k)', ['x', 'y'], session)).toEqual(['h', 'k']);
  });

  it('AC-231 sync adds, keeps and drops sliders; values feed the curves', () => {
    let g = syncSliders(withEntries('a*x + b'), session);
    expect(g.sliders?.map((s) => s.name)).toEqual(['a', 'b']);
    g = setSlider(g, 'a', { value: 3 });
    g = setSlider(g, 'b', { value: 99 }); // clamped to max 10
    const f = compileGraph(g, session)[0]!.f!;
    expect(f(2)).toBe(16);
    g = syncSliders({ ...g, entries: withEntries('a*x').entries }, session);
    expect(g.sliders).toEqual([{ name: 'a', value: 3, min: -10, max: 10, step: 0.1 }]);
    expect(setSlider(g, 'a', { min: 5, max: 1 }).sliders![0]).toEqual(g.sliders![0]);
  });

  it('AC-231 a session variable wins over a slider of the same name', () => {
    const s = { ...session, vars: { a: 7 } };
    expect(syncSliders(withEntries('a*x'), s).sliders).toBeUndefined();
  });
});

describe('AC-232 points', () => {
  it('AC-232 one point or a list of points, with expressions and sliders', () => {
    const g = setSlider(syncSliders(withEntries('(2, 3)', '[(0, 0), (1, 2), (k, sqrt(9))]'), session), 'k', { value: 4 });
    const c = compileGraph(g, session);
    expect(entryExtras(g, c[0]!, 1000).points).toEqual({ xs: [2], ys: [3] });
    expect(entryExtras(g, c[1]!, 1000).points).toEqual({ xs: [0, 1, 4], ys: [0, 2, 3] });
    expect(sampleCurve(g, c[0]!, 1000, session)).toEqual([]);
    const bad = compileEntry('(1, 2, 3)', session);
    expect(bad.ok).toBe(false);
  });
});

describe('AC-233 storage', () => {
  it('AC-233 sliders round-trip; bad ones are dropped; old graphs still load', () => {
    const g = setSlider(syncSliders(withEntries('a*x^2 + b'), session), 'a', { value: -2.5, min: -5, max: 5, step: 0.5 });
    expect(parseGraph(serializeGraph(g)).sliders).toEqual(g.sliders);
    const raw = JSON.parse(serializeGraph(g)) as Record<string, unknown>;
    raw['sliders'] = [{ name: 'a', value: 1, min: 2, max: 1, step: 1 }, { name: '1bad', value: 0, min: 0, max: 1, step: 1 }, { name: 'b', value: 0, min: 0, max: 1, step: 0.5 }];
    expect(parseGraph(JSON.stringify(raw)).sliders).toEqual([{ name: 'b', value: 0, min: 0, max: 1, step: 0.5 }]);
    const old = JSON.stringify({ v: 1, kind: 'function', entries: [{ text: 'x^2', textY: '', visible: true }], window: win, tMin: 0, tMax: 6 });
    const loaded = parseGraph(old);
    expect(loaded.entries[0]!.text).toBe('x^2');
    expect(loaded.sliders).toBeUndefined();
  });
});

describe('AC-234 speed', () => {
  it('AC-234 an implicit curve on a 1000 × 600 graph draws in under 100 ms (best of 5)', () => {
    const g = withEntries('sin(x)*cos(y) = 0.3', 'x^2 + y^2 < 30');
    const c = compileGraph(g, session);
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      sampleCurve(g, c[0]!, 1000, session);
      entryExtras(g, c[1]!, 1000);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(100);
  });
});

// --- M-40 part 2: AC-253 derivative and tangent, AC-254 sequences ---

describe('AC-253 derivative curve and tangent line', () => {
  it('AC-253 f′ of x^3 is 3x^2 along the curve', () => {
    const g = withEntries('x^3');
    g.entries[0]!.derivative = true;
    const ex = entryExtras(g, compileGraph(g, session)[0]!, 1000, session);
    const pts = pointsOf(ex.derivative!);
    expect(pts.length).toBeGreaterThan(100);
    for (const [x, d] of pts) expect(Math.abs(d - 3 * x * x)).toBeLessThan(1e-6 * (1 + 3 * x * x));
  });

  it('AC-253 the tangent at a slider x follows the slider', () => {
    let g = withEntries('sin(x)');
    g.entries[0]!.tangentAt = 'c';
    g = syncSliders(g, session);
    expect(g.sliders?.map((s) => s.name)).toEqual(['c']);
    g = setSlider(g, 'c', { value: 0 });
    let t = entryExtras(g, compileGraph(g, session)[0]!, 1000, session).tangent!;
    expect(t.slope).toBeCloseTo(1, 9);
    expect(t.y).toBeCloseTo(0, 12);
    g = setSlider(g, 'c', { value: Math.PI / 2 });
    t = entryExtras(g, compileGraph(g, session)[0]!, 1000, session).tangent!;
    expect(t.slope).toBeCloseTo(0, 8);
    expect(t.line[1]).toBeCloseTo(1, 8);
    expect(t.line[3]).toBeCloseTo(1, 8);
  });

  it('AC-253 no tangent where f is undefined; settings are stored', () => {
    const g = withEntries('sqrt(x)');
    g.entries[0]!.tangentAt = '-1';
    g.entries[0]!.derivative = true;
    expect(entryExtras(g, compileGraph(g, session)[0]!, 1000, session).tangentError).toBeTruthy();
    const back = parseGraph(serializeGraph(g));
    expect(back.entries[0]).toMatchObject({ derivative: true, tangentAt: '-1' });
  });
});

describe('AC-254 sequences', () => {
  const terms = (text: string, g: GraphState = withEntries(text)) => {
    const c = compileGraph(g, session)[0]!;
    if (c.error) throw new Error(c.error.message);
    return entryExtras(g, c, 1000, session).sequence!;
  };

  it('AC-254 explicit: u(n) = n^2 over the default range 1..20', () => {
    const s = terms('u(n) = n^2');
    expect(s.ns).toEqual(Array.from({ length: 20 }, (_, k) => k + 1));
    expect(s.values.slice(0, 5)).toEqual([1, 4, 9, 16, 25]);
  });

  it('AC-254 recursive: arithmetic and Fibonacci, over a chosen range', () => {
    expect(terms('u(n) = u(n-1) + 2; u(1) = 3').values.slice(0, 4)).toEqual([3, 5, 7, 9]);
    const g = setSequenceRange(withEntries('F(n) = F(n-1) + F(n-2); F(1) = 1; F(2) = 1'), 5, 10);
    const f = terms('', g);
    expect(f.ns).toEqual([5, 6, 7, 8, 9, 10]);
    expect(f.values).toEqual([5, 8, 13, 21, 34, 55]);
  });

  it('AC-254 the terms are drawn as points; sliders and bad input', () => {
    let g = syncSliders(withEntries('a(n) = r^n'), session);
    expect(g.sliders?.map((s) => s.name)).toEqual(['r']);
    g = setSlider(g, 'r', { value: 2 });
    const ex = entryExtras(g, compileGraph(g, session)[0]!, 1000, session);
    expect(ex.points!.ys.slice(0, 3)).toEqual([2, 4, 8]);
    expect(compileGraph(withEntries('u(n) = u(n-1) + 1'), session)[0]!.error?.message).toMatch(/starting value/);
    expect(setSequenceRange(createGraphState(), 1, 5000).seqRange).toBeUndefined();
    expect(parseGraph(serializeGraph(setSequenceRange(createGraphState(), -3, 7))).seqRange).toEqual({ nMin: -3, nMax: 7 });
  });
});
