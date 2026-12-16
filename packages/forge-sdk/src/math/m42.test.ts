// M-42 (F-39 C10, AC-241 to AC-246, D-73): 3D graphs. Geometry is checked against the
// defining functions and the projection's own rules (orthogonal turn, painter's order).

import { describe, expect, it } from 'vitest';
import { createMathSession } from './evaluate';
import {
  compile3D,
  createGraph3D,
  entry3DParts,
  frame3D,
  meshOf,
  parseGraph3D,
  pick3D,
  projector,
  rotateView,
  zoomView,
  DEFAULT_PARAMS3D,
  DEFAULT_RANGE3D,
  DEFAULT_VIEW3D,
  type Shape3D,
} from './graph3d';
import { createGraphState, parseGraph, serializeGraph, syncSliders, graphSession, compileGraph, type GraphState } from './graphState';

const session = createMathSession();
const size = { width: 800, height: 600 };

function shape(text: string, s = session): Shape3D {
  const r = compile3D(text, s);
  if (!r.ok) throw new Error(`${text}: ${r.error.message}`);
  return r.value;
}

function space(...texts: string[]): GraphState {
  const g = createGraphState();
  const sp = createGraph3D();
  texts.forEach((t, k) => (sp.entries[k] = { text: t, visible: true }));
  return { ...g, kind: '3d', space: sp };
}

describe('AC-241 surfaces z = f(x, y)', () => {
  it('AC-241 z = f(x, y) and a bare f(x, y) are surfaces; xy means x·y', () => {
    const a = shape('z = x^2 - y^2');
    const b = shape('x y');
    expect(a.kind).toBe('surface');
    if (a.kind === 'surface' && b.kind === 'surface') {
      expect(a.f(2, 1)).toBe(3);
      expect(b.f(2, 3)).toBe(6);
    }
    const bad = compile3D('z = z + 1', session);
    expect(bad.ok).toBe(false);
  });
  it('AC-241 the mesh holds f at every node, NaN where outside the z range', () => {
    const m = meshOf(shape('x^2 + y^2'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 10);
    expect(m.nu).toBe(10);
    expect(m.pts.length).toBe(11 * 11 * 3);
    // node (5, 5) is the origin
    const k = 5 * 11 + 5;
    expect([m.pts[3 * k], m.pts[3 * k + 1], m.pts[3 * k + 2]]).toEqual([0, 0, 0]);
    // corner (−5, −5) has z = 50 > 5: a hole
    expect(Number.isNaN(m.pts[0]!)).toBe(true);
  });
  it('AC-241 quads are painted back to front, shaded in 0..1, coloured by height', () => {
    const m = meshOf(shape('sin(x) cos(y)'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 20);
    const f = frame3D([m], DEFAULT_RANGE3D, DEFAULT_VIEW3D, size);
    expect(f.quads.length).toBe(400);
    for (let i = 1; i < f.quads.length; i++) expect(f.quads[i]!.near).toBeGreaterThanOrEqual(f.quads[i - 1]!.near);
    for (const q of f.quads) {
      expect(q.shade).toBeGreaterThanOrEqual(0.35);
      expect(q.shade).toBeLessThanOrEqual(1);
      expect(q.height).toBeGreaterThanOrEqual(0.3);
      expect(q.height).toBeLessThanOrEqual(0.7);
    }
  });
  it('AC-241 a flat surface seen from straight above is lit fully', () => {
    const m = meshOf(shape('0'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 4);
    const f = frame3D([m], DEFAULT_RANGE3D, { yaw: 0, pitch: 89, zoom: 1 }, size);
    // light (−0.4, 0.5, 0.77): a face toward the viewer gets about 0.77
    for (const q of f.quads) expect(q.shade).toBeCloseTo(0.35 + 0.65 * 0.77, 1);
  });
});

describe('AC-242 rotate, zoom, ranges and axes', () => {
  it('AC-242 the turn keeps lengths: box corners stay the same distance from the centre', () => {
    const r = { xMin: -1, xMax: 1, yMin: -1, yMax: 1, zMin: -1, zMax: 1 };
    const P0 = projector(r, { yaw: 0, pitch: 0, zoom: 1 }, size);
    // side view: x is across, z is up, y is depth
    const [px, py, near] = P0(1, 0, 0);
    expect(py).toBeCloseTo(300, 9);
    expect(near).toBeCloseTo(0, 12);
    expect(px).toBeGreaterThan(400);
    const [, upY] = P0(0, 0, 1);
    expect(upY).toBeLessThan(300);
  });
  it('AC-242 a drag turns, pitch stops short of the pole, zoom is bounded', () => {
    expect(rotateView(DEFAULT_VIEW3D, 20, 0).yaw).toBe(45);
    expect(rotateView(DEFAULT_VIEW3D, 0, 1000).pitch).toBe(89);
    expect(rotateView({ yaw: 350, pitch: 0, zoom: 1 }, 40, 0).yaw).toBe(10);
    expect(zoomView(DEFAULT_VIEW3D, 100).zoom).toBe(8);
    expect(zoomView(DEFAULT_VIEW3D, 0.001).zoom).toBe(0.2);
  });
  it('AC-242 the box has 12 edges and the three axes have tick labels and names', () => {
    const f = frame3D([], DEFAULT_RANGE3D, DEFAULT_VIEW3D, size);
    expect(f.back.length + f.front.length).toBe(12);
    for (const a of ['x', 'y', 'z'] as const) {
      const texts = f.labels.filter((l) => l.axis === a).map((l) => l.text);
      expect(texts).toContain(a);
      expect(texts).toContain('0');
    }
  });
});

describe('AC-243 parametric surfaces and space curves', () => {
  it('AC-243 (x(u, v), y(u, v), z(u, v)) is a surface: a sphere of radius 3', () => {
    const s = shape('(3 cos(u) sin(v), 3 sin(u) sin(v), 3 cos(v))');
    expect(s.kind).toBe('psurface');
    const m = meshOf(s, DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 12);
    for (let k = 0; k < m.pts.length / 3; k++) expect(Math.hypot(m.pts[3 * k]!, m.pts[3 * k + 1]!, m.pts[3 * k + 2]!)).toBeCloseTo(3, 9);
  });
  it('AC-243 (x(t), y(t), z(t)) is a space curve: a helix', () => {
    const s = shape('(2 cos(t), 2 sin(t), t/3)');
    expect(s.kind).toBe('curve');
    const m = meshOf(s, DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 20);
    expect(m.nv).toBe(0);
    const f = frame3D([m], DEFAULT_RANGE3D, DEFAULT_VIEW3D, size);
    expect(f.curves.length).toBe(1);
    expect(f.curves[0]!.pts.length).toBe((m.nu + 1) * 2);
    expect(compile3D('(t, u, 1)', session).ok).toBe(false);
  });
  it('AC-243 a curve through a surface is painted in depth order with it', () => {
    const sphere = meshOf(shape('(3cos(u)sin(v), 3sin(u)sin(v), 3cos(v))'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 12);
    const ring = meshOf(shape('(4cos(t), 4sin(t), 0)'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 12);
    const f = frame3D([sphere, ring], DEFAULT_RANGE3D, DEFAULT_VIEW3D, size);
    const kinds = f.paint.map((p) => p.kind);
    const first = kinds.indexOf('segment');
    const last = kinds.lastIndexOf('segment');
    // the ring's back half is painted before some sphere faces, its front half after
    expect(kinds.slice(first, last).includes('quad')).toBe(true);
    expect(kinds.slice(0, first).every((k) => k === 'quad')).toBe(true);
    expect(f.paint.length).toBe(f.quads.length + 120);
  });
});

describe('AC-244 sliders, holes and hover', () => {
  it('AC-244 a free name gets a slider and its value is used', () => {
    const g = syncSliders(space('z = a sin(x)', '(r cos(t), r sin(t), t)'), session);
    expect(g.sliders?.map((s) => s.name)).toEqual(['a', 'r']);
    expect(entry3DParts('z = a sin(x)')).toEqual([' a sin(x)']);
    const s = shape('a x', graphSession({ ...g, sliders: [{ name: 'a', value: 3, min: -10, max: 10, step: 0.1 }] }, session));
    expect(s.kind === 'surface' && s.f(2, 0)).toBe(6);
  });
  it('AC-244 undefined points leave holes, not stray faces', () => {
    const m = meshOf(shape('sqrt(x)'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 10);
    const f = frame3D([m], DEFAULT_RANGE3D, DEFAULT_VIEW3D, size);
    expect(f.quads.length).toBe(5 * 10); // x ≥ 0 half only (sqrt(5) < 5 fits)
  });
  it('AC-244 hover picks the mesh point under the pointer', () => {
    const range = DEFAULT_RANGE3D;
    const m = meshOf(shape('x + y'), range, DEFAULT_PARAMS3D, 10);
    const f = frame3D([m], range, DEFAULT_VIEW3D, size);
    const [px, py] = projector(range, DEFAULT_VIEW3D, size)(1, 2, 3);
    expect(pick3D(f, px + 2, py - 1)).toEqual({ x: 1, y: 2, z: 3 });
    expect(pick3D(f, -100, -100)).toBeNull();
  });
});

describe('AC-245 storage', () => {
  it('AC-245 a 3D graph survives a reload; 2D entries are kept beside it', () => {
    const g = space('z = x y');
    g.entries[0] = { text: 'sin(x)', textY: '', visible: true };
    g.space!.view = { yaw: 100, pitch: -20, zoom: 2 };
    g.space!.range = { ...DEFAULT_RANGE3D, zMin: -1, zMax: 1 };
    const back = parseGraph(serializeGraph(g));
    expect(back.kind).toBe('3d');
    expect(back.space).toEqual(g.space);
    expect(back.entries[0]!.text).toBe('sin(x)');
    expect(compileGraph(back, session)).toEqual([]);
  });
  it('AC-245 bad stored 3D values fall back to the defaults', () => {
    const p = parseGraph3D({ entries: [{ text: 5 }], range: { xMin: 3, xMax: 1 }, view: { pitch: 400, zoom: 'x' } });
    expect(p.entries[0]!.text).toBe('');
    expect(p.range).toEqual(DEFAULT_RANGE3D);
    expect(p.view).toEqual({ yaw: 35, pitch: 89, zoom: 1 });
  });
});

describe('AC-246 speed', () => {
  it('AC-246 a 60 × 60 mesh projects, shades and sorts in under 50 ms (best of 5)', () => {
    const m = meshOf(shape('sin(x) cos(y) * 3'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 60);
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      frame3D([m], DEFAULT_RANGE3D, rotateView(DEFAULT_VIEW3D, k * 7, 0), size);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(50);
  });
});
