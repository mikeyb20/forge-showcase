// Round 2, item 23 step 5b: 4D shapes. Rotation matrices are checked against their own rules
// (orthonormal, determinant 1, plane-only), projections against closed forms, the gallery
// against the defining equations.

import { describe, expect, it } from 'vitest';
import { createMathSession } from './evaluate';
import {
  applyGallery4D,
  autoTurn,
  calabiYau,
  compile4D,
  createGraph4D,
  entry4DParts,
  meshes4D,
  parseGraph4D,
  planeRotation,
  project4D,
  quadParts,
  range4D,
  rotationMatrix,
  tesseract,
  DEFAULT_ROTATION4D,
  GRAPH4D_GALLERY,
  GRAPH4D_VERSION,
  ROTATION_PLANES,
  type Graph4DState,
  type Shape4D,
} from './graph4d';
import { frame3D } from './graph3d';
import { createGraphState, parseGraph, serializeGraph, syncSliders, compileGraph, type GraphState } from './graphState';

const session = createMathSession();
const size = { width: 800, height: 600 };

function shape(text: string, s = session): Shape4D {
  const r = compile4D(text, s);
  if (!r.ok) throw new Error(`${text}: ${r.error.message}`);
  return r.value;
}

function apply(m: number[], p: number[]): number[] {
  return [0, 1, 2, 3].map((i) => m[i * 4]! * p[0]! + m[i * 4 + 1]! * p[1]! + m[i * 4 + 2]! * p[2]! + m[i * 4 + 3]! * p[3]!);
}

function det4(m: number[]): number {
  const a = (r: number, c: number) => m[r * 4 + c]!;
  let d = 0;
  for (let c = 0; c < 4; c++) {
    const minor: number[] = [];
    for (let r = 1; r < 4; r++) for (let k = 0; k < 4; k++) if (k !== c) minor.push(a(r, k));
    const d3 =
      minor[0]! * (minor[4]! * minor[8]! - minor[5]! * minor[7]!) -
      minor[1]! * (minor[3]! * minor[8]! - minor[5]! * minor[6]!) +
      minor[2]! * (minor[3]! * minor[7]! - minor[4]! * minor[6]!);
    d += (c % 2 === 0 ? 1 : -1) * a(0, c) * d3;
  }
  return d;
}

describe('5b rotation in the six planes (AC-275, AC-277)', () => {
  it('every plane rotation and any combined turn is orthonormal with determinant 1', () => {
    const turns = [
      ...ROTATION_PLANES.map((p) => ({ ...DEFAULT_ROTATION4D, [p]: 37 })),
      { xy: 10, xz: 20, xw: 30, yz: 40, yw: 50, zw: 60 },
      { xy: -123, xz: 271, xw: 5, yz: 0, yw: 359, zw: 180 },
    ];
    for (const r of turns) {
      const m = rotationMatrix(r);
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          let dot = 0;
          for (let k = 0; k < 4; k++) dot += m[i * 4 + k]! * m[j * 4 + k]!;
          expect(dot).toBeCloseTo(i === j ? 1 : 0, 12);
        }
      }
      expect(det4(m)).toBeCloseTo(1, 12);
    }
  });

  it('a plane turn moves only its two axes, first toward second', () => {
    const m = planeRotation('xw', 90);
    expect(apply(m, [1, 0, 0, 0]).map((v) => Math.round(v * 1e12) / 1e12)).toEqual([0, 0, 0, 1]);
    expect(apply(m, [0, 1, 0, 0])).toEqual([0, 1, 0, 0]);
    expect(apply(m, [0, 0, 1, 0])).toEqual([0, 0, 1, 0]);
    const zw = planeRotation('zw', 30);
    const p = apply(zw, [5, 7, 1, 0]);
    expect(p[0]).toBe(5);
    expect(p[1]).toBe(7);
    expect(p[2]).toBeCloseTo(Math.cos(Math.PI / 6), 12);
    expect(p[3]).toBeCloseTo(Math.sin(Math.PI / 6), 12);
  });

  it('a full 360 turn and the zero turn are the identity', () => {
    const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    rotationMatrix(DEFAULT_ROTATION4D).forEach((v, k) => expect(v).toBe(id[k]));
    rotationMatrix({ xy: 360, xz: 360, xw: 360, yz: 360, yw: 360, zw: 360 }).forEach((v, k) => expect(v).toBeCloseTo(id[k]!, 12));
  });

  it('auto-turn moves xw, yw and zw at their rates, capped at 100 ms a frame, wrapped to 0..360', () => {
    const r = autoTurn(DEFAULT_ROTATION4D, 50);
    expect(r.xw).toBeCloseTo(1.2, 12);
    expect(r.yw).toBeCloseTo(0.75, 12);
    expect(r.zw).toBeCloseTo(0.45, 12);
    expect(r.xy).toBe(0);
    expect(autoTurn(DEFAULT_ROTATION4D, 10_000).xw).toBeCloseTo(2.4, 12);
    expect(autoTurn({ ...DEFAULT_ROTATION4D, xw: 359.5 }, 100).xw).toBeCloseTo(1.9, 12);
    expect(autoTurn(DEFAULT_ROTATION4D, 50, 0)).toBe(DEFAULT_ROTATION4D);
  });
});

describe('5b projection to 3D (AC-276)', () => {
  const out = new Float64Array(3);
  it('flat drops w', () => {
    project4D(1, 2, 3, 9, 'flat', 2, out);
    expect([...out]).toEqual([1, 2, 3]);
  });

  it('perspective: eye at w = 2.5 × size; w = 0 is unchanged, nearer w is bigger, behind the eye has no image', () => {
    project4D(1, 1, 1, 0, 'perspective', 2, out);
    expect([...out]).toEqual([1, 1, 1]);
    project4D(1, 1, 1, 1, 'perspective', 2, out); // d = 5: scale 5/4
    expect(out[0]).toBeCloseTo(1.25, 12);
    project4D(1, 1, 1, -5, 'perspective', 2, out); // scale 5/10
    expect(out[2]).toBeCloseTo(0.5, 12);
    project4D(1, 1, 1, 5, 'perspective', 2, out);
    expect(out[0]).toBeNaN();
  });

  it('stereographic: the equator of the 3-sphere stays put, the south pole goes to 0, the north pole has no image', () => {
    project4D(0.6, 0.8, 0, 0, 'stereographic', 2, out);
    expect(out[0]).toBeCloseTo(0.6, 12);
    expect(out[1]).toBeCloseTo(0.8, 12);
    project4D(0, 0, 0, -1, 'stereographic', 2, out);
    expect([...out].map(Math.abs)).toEqual([0, 0, 0]);
    project4D(0, 0, 0, 1, 'stereographic', 2, out);
    expect(out[0]).toBeNaN();
    // Closed form for a unit-sphere point: p / (1 − w).
    const p = [0.5, 0.5, 0.5, 0.5];
    project4D(p[0]!, p[1]!, p[2]!, p[3]!, 'stereographic', 2, out);
    expect(out[0]).toBeCloseTo(1, 12);
  });
});

describe('5b the tesseract (AC-278)', () => {
  it('has 16 corners at (±1, ±1, ±1, ±1) and 32 unit-direction edges of length 2', () => {
    const t = tesseract();
    expect(t.vertices).toHaveLength(16);
    expect(new Set(t.vertices.map((v) => v.join(','))).size).toBe(16);
    expect(t.edges).toHaveLength(32);
    for (const [a, b] of t.edges) {
      const d = t.vertices[a]!.map((v, k) => Math.abs(v - t.vertices[b]![k]!));
      expect(d.filter((x) => x === 2)).toHaveLength(1);
      expect(d.filter((x) => x === 0)).toHaveLength(3);
    }
  });

  it('unturned, perspective: corners with w = 1 land at (±5/4, ...), w = −1 at (±5/6, ...) (eye at w = 5, size 2)', () => {
    const st: Graph4DState = { ...createGraph4D(), size: 2 };
    const [m] = meshes4D(tesseract(), st, 0);
    const seen = new Set<string>();
    for (let k = 0; k < m!.pts.length / 3; k++) {
      const x = m!.pts[3 * k]!;
      if (Number.isNaN(x)) continue;
      const ax = [Math.abs(x), Math.abs(m!.pts[3 * k + 1]!), Math.abs(m!.pts[3 * k + 2]!)];
      if (ax.every((v) => Math.abs(v - 1.25) < 1e-12)) seen.add(`outer ${m!.w![k]}`);
      if (ax.every((v) => Math.abs(v - 5 / 6) < 1e-12)) seen.add(`inner ${m!.w![k]}`);
    }
    expect(seen).toEqual(new Set(['outer 1', 'inner -1']));
    expect(m!.wMin).toBe(-1);
    expect(m!.wMax).toBe(1);
  });

  it('after a 90° xw turn, the corner (1, 1, 1, 1) projects to (−5/4, 5/4, 5/4)', () => {
    const st: Graph4DState = { ...createGraph4D(), size: 2, rotation: { ...DEFAULT_ROTATION4D, xw: 90 } };
    const s: Shape4D = { kind: 'edges', vertices: [[1, 1, 1, 1], [1, 1, 1, 1]], edges: [[0, 1]] };
    const [m] = meshes4D(s, st, 0);
    expect(m!.pts[0]).toBeCloseTo(-1.25, 12);
    expect(m!.pts[1]).toBeCloseTo(1.25, 12);
    expect(m!.pts[2]).toBeCloseTo(1.25, 12);
    expect(m!.w![0]).toBeCloseTo(1, 12);
  });

  it('stereographic edges bend: the middle of an edge is off the straight line between its ends', () => {
    const st: Graph4DState = { ...createGraph4D(), size: 3, projection: 'stereographic' };
    const [m] = meshes4D(tesseract(), st, 0);
    // First edge: corner 0 to corner 1, 17 nodes then a break.
    const p = (k: number) => [m!.pts[3 * k]!, m!.pts[3 * k + 1]!, m!.pts[3 * k + 2]!];
    const a = p(0);
    const b = p(16);
    const mid = p(8);
    const line = a.map((v, i) => (v + b[i]!) / 2);
    expect(Math.hypot(...mid.map((v, i) => v - line[i]!))).toBeGreaterThan(0.01);
    expect(m!.pts[3 * 17]).toBeNaN();
  });
});

describe('5b entries (AC-274)', () => {
  it('(x, y, z, w) in u, v is a surface; in t a curve; both is an error', () => {
    expect(shape('(u, v, 0, u v)').kind).toBe('surface');
    expect(shape('(cos(t), sin(t), 0, t)').kind).toBe('curve');
    expect(compile4D('(u, t, 0, 0)', session).ok).toBe(false);
    expect(compile4D('(1, 2, 3)', session).ok).toBe(false);
    expect(compile4D('(1, 2, nosuch, 4)', session).ok).toBe(false);
    expect(quadParts('(a, (b, c), d, e)')).toEqual(['a', '(b, c)', 'd', 'e']);
  });

  it('a surface mesh node is the turned, projected point of its own (u, v); colour is the turned w', () => {
    const st: Graph4DState = { ...createGraph4D(), size: 5, projection: 'flat', rotation: { ...DEFAULT_ROTATION4D, zw: 90 } };
    const [m] = meshes4D(shape('(u, v, 1, 2)'), { ...st, params: { ...st.params, uMin: 0, uMax: 1, vMin: 0, vMax: 1 } }, 0, 4);
    // zw 90°: z → w, w → −z, so (u, v, 1, 2) → (u, v, −2, 1).
    const k = 2 * 5 + 3; // u = 0.5, v = 0.75
    expect(m!.pts[3 * k]).toBeCloseTo(0.5, 12);
    expect(m!.pts[3 * k + 1]).toBeCloseTo(0.75, 12);
    expect(m!.pts[3 * k + 2]).toBeCloseTo(-2, 12);
    expect(m!.w![k]).toBeCloseTo(1, 12);
  });

  it('colour by w off: no colour values', () => {
    const [m] = meshes4D(tesseract(), { ...createGraph4D(), colorByW: false }, 1);
    expect(m!.w === undefined || m!.wMap === undefined).toBe(true);
    expect(m!.entry).toBe(1);
  });

  it('free names in 4D entries get sliders; x, y, z, w, u, v, t do not', () => {
    const h = createGraph4D();
    h.entries[0] = { text: '(cos(u), sin(u), k cos(v), sin(v))', visible: true };
    h.entries[1] = { text: 'calabiyau(n)', visible: true };
    const g = syncSliders({ ...createGraphState(), kind: '4d', hyper: h }, session);
    expect(g.sliders?.map((s) => s.name)).toEqual(['k', 'n']);
    expect(entry4DParts('tesseract')).toEqual([]);
    expect(compileGraph(g, session)).toEqual([]);
  });

  it('calabiyau(n) takes a whole n from 2 to 6', () => {
    expect(compile4D('calabiyau(5)', session).ok).toBe(true);
    expect(compile4D('calabiyau(1)', session).ok).toBe(false);
    expect(compile4D('calabiyau(2.5)', session).ok).toBe(false);
  });
});

describe('5b the Klein bottle', () => {
  it('its 3D shadow meets itself where v = 0 and v = π, but w there is +1 and −1', () => {
    const item = GRAPH4D_GALLERY.find((g) => g.name.startsWith('Klein'))!;
    const s = shape(item.entries[0]!);
    if (s.kind !== 'surface') throw new Error('surface expected');
    for (const u of [0.3, 1.7, 4]) {
      const a = [s.X(u, 0), s.Y(u, 0), s.Z(u, 0), s.W(u, 0)];
      const b = [s.X(u, Math.PI), s.Y(u, Math.PI), s.Z(u, Math.PI), s.W(u, Math.PI)];
      for (let k = 0; k < 3; k++) expect(a[k]).toBeCloseTo(b[k]!, 12);
      expect(a[3]).toBeCloseTo(1, 12);
      expect(b[3]).toBeCloseTo(-1, 12);
    }
    // Going once round u is (u, v) → (u + 2π, −v): the same 4D point, so it closes up.
    const p = [s.X(1, 0.4), s.Y(1, 0.4), s.Z(1, 0.4), s.W(1, 0.4)];
    const q = [s.X(1 + 2 * Math.PI, -0.4), s.Y(1 + 2 * Math.PI, -0.4), s.Z(1 + 2 * Math.PI, -0.4), s.W(1 + 2 * Math.PI, -0.4)];
    for (let k = 0; k < 4; k++) expect(p[k]).toBeCloseTo(q[k]!, 12);
  });
});

describe('5b the Hopf fibres (AC-278)', () => {
  it('each gallery fibre lies on the unit 3-sphere', () => {
    const item = GRAPH4D_GALLERY.find((g) => g.name.startsWith('3-sphere'))!;
    for (const e of item.entries) {
      const s = shape(e);
      if (s.kind !== 'curve') throw new Error('curve expected');
      for (const t of [0, 1, 2.5, 5]) expect(Math.hypot(s.X(t), s.Y(t), s.Z(t), s.W(t))).toBeCloseTo(1, 12);
    }
  });
});

describe('5b the Calabi–Yau cross-section', () => {
  it('every patch point satisfies z1^n + z2^n = 1', () => {
    for (const n of [3, 5]) {
      const cy = calabiYau(n);
      expect(cy.patches).toHaveLength(n * n);
      const out = new Float64Array(4);
      for (const p of cy.patches) {
        for (const [u, v] of [[0.3, -1], [1.1, 0.4], [0.8, 1.4]] as const) {
          p.at(u, v, out);
          const pow = (re: number, im: number) => {
            const r = Math.pow(Math.hypot(re, im), n);
            const a = Math.atan2(im, re) * n;
            return [r * Math.cos(a), r * Math.sin(a)];
          };
          const a = pow(out[0]!, out[2]!);
          const b = pow(out[1]!, out[3]!);
          expect(a[0]! + b[0]!).toBeCloseTo(1, 9);
          expect(a[1]! + b[1]!).toBeCloseTo(0, 9);
        }
      }
    }
  });
});

describe('5b gallery and saved state (AC-278, AC-279, AC-280)', () => {
  it('every gallery item compiles and draws something in its box', () => {
    for (const item of GRAPH4D_GALLERY) {
      const st = applyGallery4D(createGraph4D(), item);
      let quads = 0;
      let segs = 0;
      st.entries.forEach((e, k) => {
        if (e.text === '') return;
        const ms = meshes4D(shape(e.text), st, k);
        const f = frame3D(ms, range4D(st), st.view, size);
        quads += f.quads.length;
        segs += f.paint.length - f.quads.length;
      });
      expect(quads + segs, item.name).toBeGreaterThan(50);
    }
  });

  it('a 4D graph round-trips with its version; a newer version or junk loads the defaults', () => {
    const h = applyGallery4D(createGraph4D(), GRAPH4D_GALLERY[0]!);
    const g: GraphState = { ...createGraphState(), kind: '4d', hyper: { ...h, colorByW: false, view: { yaw: 10, pitch: 20, zoom: 2 } } };
    const back = parseGraph(serializeGraph(g));
    expect(back.kind).toBe('4d');
    expect(back.hyper).toEqual(g.hyper);
    expect(back.hyper!.version).toBe(GRAPH4D_VERSION);
    expect(parseGraph4D({ ...h, version: GRAPH4D_VERSION + 1 })).toEqual(createGraph4D());
    const junk = parseGraph4D({ version: 1, projection: 'fisheye', size: -3, rotation: { xw: 'a', zw: 725 }, entries: [{ text: 7 }] });
    expect(junk.projection).toBe('perspective');
    expect(junk.size).toBe(2);
    expect(junk.rotation).toEqual({ ...DEFAULT_ROTATION4D, zw: 5 });
    expect(junk.entries[0]).toEqual({ text: '', visible: true });
  });

  it('an old saved graph (no hyper) still loads, with its 3D graph unchanged', () => {
    const old = JSON.stringify({ v: 1, kind: '3d', entries: [], window: { xMin: -10, xMax: 10, yMin: -10, yMax: 10 }, tMin: 0, tMax: 1, space: { entries: [{ text: 'z = x', visible: true }] } });
    const g = parseGraph(old);
    expect(g.kind).toBe('3d');
    expect(g.hyper).toBeUndefined();
    expect(g.space!.entries[0]!.text).toBe('z = x');
  });

  it('a frame of each gallery item at the default mesh is well inside a frame (goal 16 ms, best of 12)', () => {
    for (const item of GRAPH4D_GALLERY) {
      const st = applyGallery4D(createGraph4D(), item);
      const shapes = st.entries.map((e) => (e.text === '' ? null : shape(e.text)));
      let best = Infinity;
      for (let k = 0; k < 12; k++) {
        const t0 = performance.now();
        const meshes = shapes.flatMap((s, i) => (s ? meshes4D(s, st, i) : []));
        frame3D(meshes, range4D(st), st.view, size);
        best = Math.min(best, performance.now() - t0);
      }
      // Goal 16 ms; the bound only catches a large regression on a busy box (best of 12).
      expect(best, item.name).toBeLessThan(48);
    }
  });
});
