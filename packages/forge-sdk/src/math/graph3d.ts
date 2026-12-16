// packages/forge-sdk/src/math/graph3d.ts
// 3D graphs (M-42, F-39 C10, AC-241..246): what a 3D entry is, its mesh, and one drawn frame
// (projected, depth-sorted, shaded quads plus axes), so a plain 2D canvas can draw it. No
// WebGL and no 3D library: the painter's algorithm on a mesh of at most 80 × 80 cells.
//   z = f(x, y)  or  f(x, y)                      a surface over the x, y range
//   (x(u, v), y(u, v), z(u, v))                   a parametric surface over the u, v range
//   (x(t), y(t), z(t))                            a space curve over the t range
//   w = f(z)                                      a complex function of z = x + iy: height |w|,
//                                                 colour the angle of w (round 2, item 23)
// Any entry can also be coloured by a second expression in x, y, z (and u, v or t), the
// "fourth value" (round 2, item 23 step 5a).

import type { MathNode } from './ast';
import { compileNodeToFunction, compileNodeToFunction2, compileNodeToFunctionN, type CompiledFn, type CompiledFn2, type CompiledFnN } from './compile';
import { MathError, toErrorInfo } from './errors';
import { evaluateNodeIn, type MathResult, type MathSession } from './evaluate';
import { complex } from './values';
import { parseExpression } from './parser';
import { niceTicks } from './plot';
import { formatReal } from './format';

export const GRAPH3D_MAX_ENTRIES = 3;
export const MESH_MAX = 80;

export interface Range3D {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
}

export interface ParamRange3D {
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  tMin: number;
  tMax: number;
}

/** Turn about the z axis and tilt above the x-y plane, in degrees; zoom 1 fits the box. */
export interface View3D {
  yaw: number;
  pitch: number;
  zoom: number;
}

/** How a colour value becomes a colour: a ramp from its lowest to its highest, or a wheel (an angle). */
export type ColorMap3D = 'ramp' | 'wheel';

export interface Graph3DEntry {
  text: string;
  visible: boolean;
  /** Colour by this expression in x, y, z (and u, v or t) instead of by height; blank = by height. */
  color?: string;
  /** How `color` maps to colours; default ramp. */
  colorMap?: ColorMap3D;
}

export interface Graph3DState {
  entries: Graph3DEntry[];
  range: Range3D;
  params: ParamRange3D;
  view: View3D;
}

export const DEFAULT_RANGE3D: Range3D = { xMin: -5, xMax: 5, yMin: -5, yMax: 5, zMin: -5, zMax: 5 };
export const DEFAULT_PARAMS3D: ParamRange3D = { uMin: 0, uMax: 2 * Math.PI, vMin: 0, vMax: Math.PI, tMin: 0, tMax: 4 * Math.PI };
export const DEFAULT_VIEW3D: View3D = { yaw: 35, pitch: 25, zoom: 1 };

export function createGraph3D(): Graph3DState {
  return {
    entries: Array.from({ length: GRAPH3D_MAX_ENTRIES }, () => ({ text: '', visible: true })),
    range: { ...DEFAULT_RANGE3D },
    params: { ...DEFAULT_PARAMS3D },
    view: { ...DEFAULT_VIEW3D },
  };
}

// --- entries ---

export type Shape3D =
  | { kind: 'surface'; f: CompiledFn2 }
  | { kind: 'psurface'; X: CompiledFn2; Y: CompiledFn2; Z: CompiledFn2 }
  | { kind: 'curve'; X: CompiledFn; Y: CompiledFn; Z: CompiledFn }
  /** w = f(z): `F` writes |w| and the angle of w (radians, −π..π) for z = x + iy. */
  | { kind: 'complex'; F: (x: number, y: number, out: Float64Array) => void };

function mentions(node: MathNode, name: string): boolean {
  switch (node.type) {
    case 'name':
      return node.name === name;
    case 'num':
      return false;
    case 'neg':
    case 'postfix':
      return mentions(node.arg, name);
    case 'binary':
      return mentions(node.left, name) || mentions(node.right, name);
    case 'call':
      return node.args.some((a) => mentions(a, name));
    case 'list':
      return node.items.some((a) => mentions(a, name));
    case 'index':
      return mentions(node.target, name) || mentions(node.index, name);
  }
}

// "(a, b, c)" at the top: its three parts, else null.
function tripleParts(text: string): string[] | null {
  const t = text.trim();
  if (!t.startsWith('(') || !t.endsWith(')')) return null;
  const parts: string[] = [];
  let depth = 0;
  let start = 1;
  for (let i = 1; i < t.length - 1; i++) {
    const c = t[i]!;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') {
      depth--;
      if (depth < 0) return null; // "(a)(b)": the first bracket closes early
    } else if (c === ',' && depth === 0) {
      parts.push(t.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(t.slice(start, t.length - 1));
  return parts.length === 3 ? parts.map((p) => p.trim()) : null;
}

/** The variables a 3D entry's free-name scan should skip. */
export const GRAPH3D_VARIABLES = ['x', 'y', 'z', 'u', 'v', 't'] as const;

/** The expressions inside a 3D entry, for the slider scan (z = and w = are dropped). */
export function entry3DParts(text: string): string[] {
  const t = text.trim();
  if (t === '') return [];
  return tripleParts(t) ?? [t.replace(/^[zw]\s*=(?!=)/, '')];
}

const COMPLEX_RE = /^w\s*=(?!=)/;

// w = f(z) through the evaluator (the compiler is real-only): about 10 µs a point, so a 41 × 41
// mesh is well inside a frame.
function compileComplex(body: string, session: MathSession): Shape3D {
  const node = parseExpression(body);
  if (mentions(node, 'x') || mentions(node, 'y')) throw new MathError('Syntax', 'Write a complex function in z only, as w = f(z)');
  const probe = evaluateNodeIn(node, session, { z: complex(0.5, 0.25) });
  if (typeof probe !== 'number' && probe.kind !== 'complex') throw new MathError('Domain', 'w = f(z) needs a number for each z');
  return {
    kind: 'complex',
    F: (x, y, out) => {
      let v;
      try {
        v = evaluateNodeIn(node, session, { z: complex(x, y) });
      } catch (e) {
        if (e instanceof MathError) {
          out[0] = NaN;
          out[1] = NaN;
          return;
        }
        throw e;
      }
      if (typeof v === 'number') {
        out[0] = Math.abs(v);
        out[1] = v < 0 ? Math.PI : 0;
      } else if (v.kind === 'complex') {
        out[0] = Math.hypot(v.re, v.im);
        out[1] = Math.atan2(v.im, v.re);
      } else {
        out[0] = NaN;
        out[1] = NaN;
      }
    },
  };
}

export function compile3D(text: string, session: MathSession): MathResult<Shape3D> {
  try {
    const t = text.trim();
    const parts = tripleParts(t);
    if (parts) {
      const nodes = parts.map((p) => parseExpression(p));
      const usesT = nodes.some((n) => mentions(n, 't'));
      const usesUV = nodes.some((n) => mentions(n, 'u') || mentions(n, 'v'));
      if (usesT && usesUV) throw new MathError('Syntax', 'Use t for a curve or u and v for a surface, not both');
      if (usesT) {
        const [X, Y, Z] = nodes.map((n) => compileNodeToFunction(n, { variable: 't', session })) as [CompiledFn, CompiledFn, CompiledFn];
        return { ok: true, value: { kind: 'curve', X, Y, Z } };
      }
      const [X, Y, Z] = nodes.map((n) => compileNodeToFunction2(n, { variables: ['u', 'v'], session })) as [CompiledFn2, CompiledFn2, CompiledFn2];
      return { ok: true, value: { kind: 'psurface', X, Y, Z } };
    }
    if (COMPLEX_RE.test(t)) return { ok: true, value: compileComplex(t.replace(COMPLEX_RE, ''), session) };
    const body = t.replace(/^z\s*=(?!=)/, '');
    const node = parseExpression(body);
    if (mentions(node, 'z')) throw new MathError('Syntax', 'Write a surface as z = f(x, y)');
    return { ok: true, value: { kind: 'surface', f: compileNodeToFunction2(node, { session }) } };
  } catch (e) {
    if (e instanceof MathError) return { ok: false, error: toErrorInfo(e) };
    if (e instanceof RangeError) return { ok: false, error: { kind: 'TooDeep', message: 'Too deep to work out' } };
    throw e;
  }
}

// --- colour by a fourth value ---

/** A colour value at a mesh point: (x, y, z, u, v, t) → number. */
export type ColorFn3D = CompiledFnN;

/** The names a colour expression may use; u, v and t are the shape's own parameters. */
export const COLOR3D_VARIABLES = ['x', 'y', 'z', 'u', 'v', 't'] as const;

/** Compile a colour expression (blank = none). */
export function compileColor3D(text: string, session: MathSession): MathResult<ColorFn3D | null> {
  const t = text.trim();
  if (t === '') return { ok: true, value: null };
  try {
    return { ok: true, value: compileNodeToFunctionN(parseExpression(t), { variables: COLOR3D_VARIABLES, session }) };
  } catch (e) {
    if (e instanceof MathError) return { ok: false, error: toErrorInfo(e) };
    if (e instanceof RangeError) return { ok: false, error: { kind: 'TooDeep', message: 'Too deep to work out' } };
    throw e;
  }
}

// --- meshes ---

/** Grid of points: x, y, z per node (NaN = a hole); `nu` × `nv` cells. A curve has nv = 0. */
export interface Mesh3D {
  pts: Float64Array;
  nu: number;
  nv: number;
  /** The colour value per node, when the entry is coloured by one (NaN where it is undefined). */
  w?: Float64Array;
  /** How `w` maps to colours. */
  wMap?: ColorMap3D;
  /** Lowest and highest finite `w` on the mesh (for the ramp and the key). */
  wMin?: number;
  wMax?: number;
  /** Which entry's colour it takes, when not its place in the list (4D shapes give several meshes). */
  entry?: number;
}

/**
 * The points of a shape; a surface z outside the z range is a hole (the box clips it). With
 * `color`, each node also gets a colour value from (x, y, z, u, v, t); a complex function is
 * always coloured by the angle of w on the wheel.
 */
export function meshOf(shape: Shape3D, range: Range3D, params: ParamRange3D, n = 40, color?: { fn: ColorFn3D; map: ColorMap3D } | null): Mesh3D {
  const cells = Math.max(2, Math.min(MESH_MAX, Math.floor(n)));
  const args = new Float64Array(6);
  if (shape.kind === 'curve') {
    const steps = cells * 10;
    const pts = new Float64Array((steps + 1) * 3);
    const w = color ? new Float64Array(steps + 1) : null;
    for (let k = 0; k <= steps; k++) {
      const t = params.tMin + ((params.tMax - params.tMin) * k) / steps;
      put(pts, k, shape.X(t), shape.Y(t), shape.Z(t), range);
      if (w && color) w[k] = colorAt(color.fn, args, pts, k, NaN, NaN, t);
    }
    return withW({ pts, nu: steps, nv: 0 }, w, color?.map);
  }
  const count = (cells + 1) * (cells + 1);
  const pts = new Float64Array(count * 3);
  const w = color || shape.kind === 'complex' ? new Float64Array(count) : null;
  const out = new Float64Array(2);
  for (let i = 0; i <= cells; i++) {
    for (let j = 0; j <= cells; j++) {
      const k = i * (cells + 1) + j;
      let u = NaN;
      let v = NaN;
      if (shape.kind === 'surface' || shape.kind === 'complex') {
        const x = range.xMin + ((range.xMax - range.xMin) * i) / cells;
        const y = range.yMin + ((range.yMax - range.yMin) * j) / cells;
        if (shape.kind === 'surface') put(pts, k, x, y, shape.f(x, y), range);
        else {
          shape.F(x, y, out);
          put(pts, k, x, y, out[0]!, range);
          if (w && !color) w[k] = Number.isNaN(pts[3 * k]!) ? NaN : out[1]!;
        }
      } else {
        u = params.uMin + ((params.uMax - params.uMin) * i) / cells;
        v = params.vMin + ((params.vMax - params.vMin) * j) / cells;
        put(pts, k, shape.X(u, v), shape.Y(u, v), shape.Z(u, v), range);
      }
      if (w && color) w[k] = colorAt(color.fn, args, pts, k, u, v, NaN);
    }
  }
  return withW({ pts, nu: cells, nv: cells }, w, color ? color.map : shape.kind === 'complex' ? 'wheel' : undefined);
}

function colorAt(fn: ColorFn3D, args: Float64Array, pts: Float64Array, k: number, u: number, v: number, t: number): number {
  const x = pts[3 * k]!;
  if (Number.isNaN(x)) return NaN;
  args[0] = x;
  args[1] = pts[3 * k + 1]!;
  args[2] = pts[3 * k + 2]!;
  args[3] = u;
  args[4] = v;
  args[5] = t;
  const r = fn(args);
  return Number.isFinite(r) ? r : NaN;
}

function withW(mesh: Mesh3D, w: Float64Array | null, map: ColorMap3D | undefined): Mesh3D {
  if (!w || !map) return mesh;
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of w) {
    if (!Number.isFinite(x)) continue;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return lo <= hi ? { ...mesh, w, wMap: map, wMin: lo, wMax: hi } : { ...mesh, w, wMap: map };
}

/**
 * A colour value as 0..1 along the colour map: the ramp spans the mesh's lowest to highest
 * value (all one value = the middle); the wheel reads the value as an angle in radians, one
 * turn being 0..1. NaN stays NaN (painted by height).
 */
export function colorTone(w: number, map: ColorMap3D, lo: number, hi: number): number {
  if (!Number.isFinite(w)) return NaN;
  if (map === 'wheel') {
    const turn = w / (2 * Math.PI);
    return turn - Math.floor(turn);
  }
  return hi > lo ? (w - lo) / (hi - lo) : 0.5;
}

function put(pts: Float64Array, k: number, x: number, y: number, z: number, r: Range3D): void {
  const inside =
    Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) &&
    x >= r.xMin && x <= r.xMax && y >= r.yMin && y <= r.yMax && z >= r.zMin && z <= r.zMax;
  pts[3 * k] = inside ? x : NaN;
  pts[3 * k + 1] = inside ? y : NaN;
  pts[3 * k + 2] = inside ? z : NaN;
}

// --- projection ---

export interface Size3D {
  width: number;
  height: number;
}

/** Box half-height relative to its half-width (a cube, so equal ranges look equal). */
const BOX_Z = 1;
const CAMERA = 4;

/** Graph (x, y, z) turned to the viewer: (right, up, near) in box units, the box being 2 wide. */
export function rotator(range: Range3D, view: View3D): (x: number, y: number, z: number) => [number, number, number] {
  const yaw = (view.yaw * Math.PI) / 180;
  const pitch = (view.pitch * Math.PI) / 180;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const nx = 2 / (range.xMax - range.xMin);
  const ny = 2 / (range.yMax - range.yMin);
  const nz = (2 * BOX_Z) / (range.zMax - range.zMin);
  return (x, y, z) => {
    const a = (x - range.xMin) * nx - 1;
    const b = (y - range.yMin) * ny - 1;
    const c = (z - range.zMin) * nz - BOX_Z;
    const x1 = a * cy - b * sy;
    const y1 = a * sy + b * cy;
    return [x1, c * cp + y1 * sp, c * sp - y1 * cp];
  };
}

/** A projector: graph (x, y, z) to screen px, py and nearness to the viewer (bigger = nearer). */
export function projector(range: Range3D, view: View3D, size: Size3D): (x: number, y: number, z: number) => [number, number, number] {
  const rot = rotator(range, view);
  const R = 0.24 * view.zoom * Math.min(size.width, size.height);
  const ox = size.width / 2;
  const oy = size.height / 2;
  return (x, y, z) => {
    const [right, up, near] = rot(x, y, z);
    const s = CAMERA / (CAMERA - near);
    return [ox + right * s * R, oy - up * s * R, near];
  };
}

/** One filled cell: its four screen corners, shade 0..1 from the light, height 0..1 for colour. */
export interface Quad3D {
  pts: [number, number, number, number, number, number, number, number];
  near: number;
  shade: number;
  height: number;
  entry: number;
  /** Colour-by value as 0..1 along `map` (absent: colour by height). */
  tone?: number;
  map?: ColorMap3D;
}

export interface Polyline3D {
  pts: number[];
  entry: number;
}

/** One piece of a space curve, for painting in depth order with the quads. */
export interface Segment3D {
  pts: [number, number, number, number];
  near: number;
  entry: number;
  /** Colour-by value as 0..1 along `map` (absent: the entry's colour). */
  tone?: number;
  map?: ColorMap3D;
}

export interface Frame3D {
  /** Back to front. */
  quads: Quad3D[];
  curves: Polyline3D[];
  /** Quads and curve pieces together, back to front: paint in this order. */
  paint: ({ kind: 'quad'; quad: Quad3D } | { kind: 'segment'; segment: Segment3D })[];
  /** Box edges behind the surfaces, as [x0, y0, x1, y1]. */
  back: number[][];
  /** Box edges in front of the surfaces. */
  front: number[][];
  labels: { x: number; y: number; text: string; axis: 'x' | 'y' | 'z' }[];
  /** For hover: screen point and graph point of every mesh node. */
  nodes: { px: number; py: number; near: number; x: number; y: number; z: number }[];
}

// In (screen x, screen up, toward viewer), made a unit vector.
const LIGHT = ((v: [number, number, number]) => v.map((c) => c / Math.hypot(...v)) as [number, number, number])([-0.4, 0.5, 0.77]);

/** Project, shade and depth-sort every mesh; build the box and its tick labels. */
export function frame3D(meshes: readonly (Mesh3D | null)[], range: Range3D, view: View3D, size: Size3D): Frame3D {
  const P = projector(range, view, size);
  const rot = rotator(range, view);
  const quads: Quad3D[] = [];
  const curves: Polyline3D[] = [];
  const nodes: Frame3D['nodes'] = [];
  const segments: Segment3D[] = [];
  const zSpan = range.zMax - range.zMin;
  meshes.forEach((m, place) => {
    if (!m) return;
    const entry = m.entry ?? place;
    const count = m.pts.length / 3;
    const scr = new Float64Array(count * 3);
    for (let k = 0; k < count; k++) {
      const x = m.pts[3 * k]!;
      if (Number.isNaN(x)) {
        scr[3 * k] = NaN;
        continue;
      }
      const [px, py, near] = P(x, m.pts[3 * k + 1]!, m.pts[3 * k + 2]!);
      scr[3 * k] = px;
      scr[3 * k + 1] = py;
      scr[3 * k + 2] = near;
      if (m.nv > 0 || k % 10 === 0) nodes.push({ px, py, near, x, y: m.pts[3 * k + 1]!, z: m.pts[3 * k + 2]! });
    }
    const tone = (ks: readonly number[]): Pick<Quad3D, 'tone' | 'map'> => {
      if (!m.w || !m.wMap) return {};
      let sum = 0;
      for (const k of ks) sum += m.w[k]!;
      const mean = sum / ks.length;
      if (!Number.isFinite(mean)) return {};
      // The wheel averages angles by their mean direction, so −π and π don't make 0.
      if (m.wMap === 'wheel') {
        let c = 0;
        let s = 0;
        for (const k of ks) {
          c += Math.cos(m.w[k]!);
          s += Math.sin(m.w[k]!);
        }
        return { tone: colorTone(Math.atan2(s, c), 'wheel', 0, 0), map: 'wheel' };
      }
      return { tone: colorTone(mean, 'ramp', m.wMin ?? 0, m.wMax ?? 0), map: 'ramp' };
    };
    if (m.nv === 0) {
      let cur: number[] = [];
      for (let k = 0; k < count; k++) {
        if (k > 0 && !Number.isNaN(scr[3 * k]!) && !Number.isNaN(scr[3 * k - 3]!)) {
          segments.push({
            pts: [scr[3 * k - 3]!, scr[3 * k - 2]!, scr[3 * k]!, scr[3 * k + 1]!],
            near: (scr[3 * k - 1]! + scr[3 * k + 2]!) / 2,
            entry,
            ...tone([k - 1, k]),
          });
        }
        if (Number.isNaN(scr[3 * k]!)) {
          if (cur.length >= 4) curves.push({ pts: cur, entry });
          cur = [];
          continue;
        }
        cur.push(scr[3 * k]!, scr[3 * k + 1]!);
      }
      if (cur.length >= 4) curves.push({ pts: cur, entry });
      return;
    }
    const w = m.nv + 1;
    for (let i = 0; i < m.nu; i++) {
      for (let j = 0; j < m.nv; j++) {
        const ks = [i * w + j, (i + 1) * w + j, (i + 1) * w + j + 1, i * w + j + 1];
        if (ks.some((k) => Number.isNaN(scr[3 * k]!))) continue;
        const q = ks.flatMap((k) => [scr[3 * k]!, scr[3 * k + 1]!]) as Quad3D['pts'];
        const near = (scr[3 * ks[0]! + 2]! + scr[3 * ks[1]! + 2]! + scr[3 * ks[2]! + 2]! + scr[3 * ks[3]! + 2]!) / 4;
        // Normal from the diagonals in turned box units; the light is fixed to the viewer.
        const r = ks.map((k) => rot(m.pts[3 * k]!, m.pts[3 * k + 1]!, m.pts[3 * k + 2]!));
        const d1 = [r[2]![0] - r[0]![0], r[2]![1] - r[0]![1], r[2]![2] - r[0]![2]];
        const d2 = [r[3]![0] - r[1]![0], r[3]![1] - r[1]![1], r[3]![2] - r[1]![2]];
        const nX = d1[1]! * d2[2]! - d1[2]! * d2[1]!;
        const nY = d1[2]! * d2[0]! - d1[0]! * d2[2]!;
        const nZ = d1[0]! * d2[1]! - d1[1]! * d2[0]!;
        const len = Math.hypot(nX, nY, nZ) || 1;
        const lit = Math.abs((nX * LIGHT[0] + nY * LIGHT[1] + nZ * LIGHT[2]) / len);
        const zMean = (m.pts[3 * ks[0]! + 2]! + m.pts[3 * ks[1]! + 2]! + m.pts[3 * ks[2]! + 2]! + m.pts[3 * ks[3]! + 2]!) / 4;
        quads.push({ pts: q, near, shade: 0.35 + 0.65 * lit, height: zSpan > 0 ? (zMean - range.zMin) / zSpan : 0.5, entry, ...tone(ks) });
      }
    }
  });
  quads.sort((a, b) => a.near - b.near);
  const paint: Frame3D['paint'] = [
    ...quads.map((quad) => ({ kind: 'quad' as const, quad, near: quad.near })),
    ...segments.map((segment) => ({ kind: 'segment' as const, segment, near: segment.near })),
  ]
    .sort((a, b) => a.near - b.near)
    .map((p) => (p.kind === 'quad' ? { kind: 'quad' as const, quad: p.quad } : { kind: 'segment' as const, segment: p.segment }));

  // The box: 12 edges; an edge is in front when both its ends are nearer than the centre.
  const cx = [range.xMin, range.xMax];
  const cyv = [range.yMin, range.yMax];
  const cz = [range.zMin, range.zMax];
  const corner = (i: number, j: number, k: number) => P(cx[i]!, cyv[j]!, cz[k]!);
  const back: number[][] = [];
  const front: number[][] = [];
  const edges: [number[], number[]][] = [];
  for (const j of [0, 1]) for (const k of [0, 1]) edges.push([[0, j, k], [1, j, k]]);
  for (const i of [0, 1]) for (const k of [0, 1]) edges.push([[i, 0, k], [i, 1, k]]);
  for (const i of [0, 1]) for (const j of [0, 1]) edges.push([[i, j, 0], [i, j, 1]]);
  for (const [a, b] of edges) {
    const p = corner(a[0]!, a[1]!, a[2]!);
    const q = corner(b[0]!, b[1]!, b[2]!);
    (p[2] > 0.05 && q[2] > 0.05 ? front : back).push([p[0], p[1], q[0], q[1]]);
  }

  // Ticks: x along the bottom edge nearest the viewer in y, y along the nearest in x, z on the
  // vertical edge farthest left on screen.
  const labels: Frame3D['labels'] = [];
  const nearY = corner(0, 0, 0)[2] + corner(1, 0, 0)[2] > corner(0, 1, 0)[2] + corner(1, 1, 0)[2] ? 0 : 1;
  const nearX = corner(0, 0, 0)[2] + corner(0, 1, 0)[2] > corner(1, 0, 0)[2] + corner(1, 1, 0)[2] ? 0 : 1;
  const tick = (lo: number, hi: number) => niceTicks(lo, hi, 4).ticks;
  for (const x of tick(range.xMin, range.xMax)) {
    const [px, py] = P(x, cyv[nearY]!, range.zMin);
    labels.push({ x: px, y: py + 14, text: formatReal(x, 4), axis: 'x' });
  }
  for (const y of tick(range.yMin, range.yMax)) {
    const [px, py] = P(cx[nearX]!, y, range.zMin);
    labels.push({ x: px, y: py + 14, text: formatReal(y, 4), axis: 'y' });
  }
  let left: [number, number] = [0, 0];
  let leftPx = Infinity;
  for (const i of [0, 1]) {
    for (const j of [0, 1]) {
      const px = corner(i, j, 0)[0];
      if (px < leftPx) {
        leftPx = px;
        left = [i, j];
      }
    }
  }
  for (const z of tick(range.zMin, range.zMax)) {
    const [px, py] = P(cx[left[0]]!, cyv[left[1]]!, z);
    labels.push({ x: px - 8, y: py, text: formatReal(z, 4), axis: 'z' });
  }
  const mid = (i: number | null, j: number | null, k: number | null) =>
    P(i === null ? (range.xMin + range.xMax) / 2 : cx[i]!, j === null ? (range.yMin + range.yMax) / 2 : cyv[j]!, k === null ? (range.zMin + range.zMax) / 2 : cz[k]!);
  const xName = mid(null, nearY, 0);
  const yName = mid(nearX, null, 0);
  const zTop = P(cx[left[0]]!, cyv[left[1]]!, range.zMax);
  labels.push({ x: xName[0], y: xName[1] + 30, text: 'x', axis: 'x' });
  labels.push({ x: yName[0], y: yName[1] + 30, text: 'y', axis: 'y' });
  labels.push({ x: zTop[0] - 8, y: zTop[1] - 14, text: 'z', axis: 'z' });

  return { quads, curves, paint, back, front, labels, nodes };
}

/** The mesh point nearest (px, py) on screen, within `radius` px, preferring the nearest to the viewer. */
export function pick3D(frame: Frame3D, px: number, py: number, radius = 14): { x: number; y: number; z: number } | null {
  let best: Frame3D['nodes'][number] | null = null;
  let bestScore = Infinity;
  for (const n of frame.nodes) {
    const d = Math.hypot(n.px - px, n.py - py);
    if (d > radius) continue;
    const score = d - n.near * 4;
    if (score < bestScore) {
      bestScore = score;
      best = n;
    }
  }
  return best ? { x: best.x, y: best.y, z: best.z } : null;
}

// --- view and storage ---

/** Turn by a drag of (dx, dy) px: 0.5° per px; tilt kept within −89..89. */
export function rotateView(view: View3D, dx: number, dy: number): View3D {
  const yaw = (((view.yaw + dx * 0.5) % 360) + 360) % 360;
  const pitch = Math.max(-89, Math.min(89, view.pitch + dy * 0.5));
  return { ...view, yaw, pitch };
}

export function zoomView(view: View3D, factor: number): View3D {
  return { ...view, zoom: Math.max(0.2, Math.min(8, view.zoom * factor)) };
}

export function isValidRange3D(r: Range3D): boolean {
  const ok = (a: number, b: number) => Number.isFinite(a) && Number.isFinite(b) && b > a;
  return ok(r.xMin, r.xMax) && ok(r.yMin, r.yMax) && ok(r.zMin, r.zMax);
}

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Read a stored 3D graph; anything bad falls back to the defaults. */
export function parseGraph3D(v: unknown): Graph3DState {
  const fresh = createGraph3D();
  if (typeof v !== 'object' || v === null) return fresh;
  const o = v as Record<string, unknown>;
  const entries = fresh.entries.map((b, k) => {
    const e = Array.isArray(o['entries']) ? (o['entries'][k] as Record<string, unknown> | undefined) : undefined;
    if (!e || typeof e !== 'object') return b;
    const out: Graph3DEntry = { text: typeof e['text'] === 'string' ? e['text'].slice(0, 500) : '', visible: e['visible'] !== false };
    if (typeof e['color'] === 'string' && e['color'].trim() !== '') out.color = e['color'].slice(0, 500);
    if (e['colorMap'] === 'wheel' || e['colorMap'] === 'ramp') out.colorMap = e['colorMap'];
    return out;
  });
  const r = (o['range'] ?? {}) as Record<string, unknown>;
  const range: Range3D = {
    xMin: num(r['xMin'], NaN), xMax: num(r['xMax'], NaN),
    yMin: num(r['yMin'], NaN), yMax: num(r['yMax'], NaN),
    zMin: num(r['zMin'], NaN), zMax: num(r['zMax'], NaN),
  };
  const p = (o['params'] ?? {}) as Record<string, unknown>;
  const params: ParamRange3D = {
    uMin: num(p['uMin'], fresh.params.uMin), uMax: num(p['uMax'], fresh.params.uMax),
    vMin: num(p['vMin'], fresh.params.vMin), vMax: num(p['vMax'], fresh.params.vMax),
    tMin: num(p['tMin'], fresh.params.tMin), tMax: num(p['tMax'], fresh.params.tMax),
  };
  const pv = (o['view'] ?? {}) as Record<string, unknown>;
  const view = {
    yaw: num(pv['yaw'], fresh.view.yaw),
    pitch: Math.max(-89, Math.min(89, num(pv['pitch'], fresh.view.pitch))),
    zoom: Math.max(0.2, Math.min(8, num(pv['zoom'], fresh.view.zoom))),
  };
  const paramsOk = params.uMax > params.uMin && params.vMax > params.vMin && params.tMax > params.tMin;
  return { entries, range: isValidRange3D(range) ? range : fresh.range, params: paramsOk ? params : fresh.params, view };
}

// --- ready-made entries ---

export interface Graph3DPreset {
  name: string;
  entry: Graph3DEntry;
  /** What to try with it. */
  hint: string;
  /** A box that shows it well, applied with it. */
  range?: Range3D;
}

/** Examples for the "fourth value" (round 2, item 23 step 5a): colour and animation. */
export const GRAPH3D_PRESETS: readonly Graph3DPreset[] = [
  {
    name: 'Complex: (z² − 1)/(z² + 1)',
    entry: { text: 'w = (z^2 - 1)/(z^2 + 1)', visible: true },
    hint: 'Height is |w|, colour is the angle of w: the colours turn once round each zero and pole.',
    range: { xMin: -2, xMax: 2, yMin: -2, yMax: 2, zMin: 0, zMax: 3 },
  },
  {
    name: 'Complex: z³ − 1',
    entry: { text: 'w = z^3 - 1', visible: true },
    hint: 'Three zeros on the unit circle; each shows every colour once round it.',
    range: { xMin: -1.5, xMax: 1.5, yMin: -1.5, yMax: 1.5, zMin: 0, zMax: 3 },
  },
  {
    name: 'Ripple in time',
    entry: { text: 'z = sin(sqrt(x^2 + y^2) - a)', visible: true },
    hint: 'Press play on slider a: the ripple moves outward.',
  },
  {
    name: 'Bowl coloured by slope',
    entry: { text: 'z = (x^2 + y^2)/5', visible: true, color: 'sqrt(x^2 + y^2)' },
    hint: 'Colour shows the distance from the middle, a value the height alone hides.',
  },
  {
    name: 'Sphere coloured by a wave',
    entry: { text: '(3cos(u)sin(v), 3sin(u)sin(v), 3cos(v))', visible: true, color: 'sin(3u + a)', colorMap: 'ramp' },
    hint: 'A value on the sphere drawn as colour; play slider a to make it travel.',
  },
];
