// packages/forge-sdk/src/math/graph4d.ts
// 4D shapes (round 2, fix list item 23 step 5b): a 4D shape is turned in any of the six
// rotation planes (xy, xz, xw, yz, yw, zw), projected to 3D (perspective, flat or
// stereographic), and then drawn by the 3D painter (graph3d.ts frame3D) with colour = w.
//   (x, y, z, w) in u and v        a surface
//   (x, y, z, w) in t              a curve
//   tesseract                      the 4D cube's 32 edges
//   calabiyau(n)                   a cross-section of the Fermat quintic-type surface
//                                  z1^n + z2^n = 1 in C², as n² patches (Hanson's picture)

import type { MathNode } from './ast';
import { compileNodeToFunction, compileNodeToFunction2, type CompiledFn, type CompiledFn2 } from './compile';
import { MathError, toErrorInfo } from './errors';
import { evaluateNodeIn, type MathResult, type MathSession } from './evaluate';
import { parseExpression } from './parser';
import { DEFAULT_VIEW3D, MESH_MAX, type Mesh3D, type ParamRange3D, type Range3D, type View3D } from './graph3d';

export const GRAPH4D_VERSION = 1;
export const GRAPH4D_MAX_ENTRIES = 3;

/** Turns in the six planes of 4D space, in degrees. */
export interface Rotation4D {
  xy: number;
  xz: number;
  xw: number;
  yz: number;
  yw: number;
  zw: number;
}

export const ROTATION_PLANES = ['xy', 'xz', 'xw', 'yz', 'yw', 'zw'] as const;
export type RotationPlane = (typeof ROTATION_PLANES)[number];

/**
 * How 4D becomes 3D: perspective (an eye on the w axis, nearer w looks bigger), flat (drop w),
 * or stereographic (each point from the "north pole" of its own 3-sphere, so circles stay circles).
 */
export type Projection4D = 'perspective' | 'flat' | 'stereographic';
export const PROJECTIONS_4D: readonly Projection4D[] = ['perspective', 'flat', 'stereographic'];

export interface Graph4DEntry {
  text: string;
  visible: boolean;
}

export interface Graph4DState {
  /** Saved-state version; a newer one loads as the defaults. */
  version: number;
  entries: Graph4DEntry[];
  params: ParamRange3D;
  rotation: Rotation4D;
  projection: Projection4D;
  /** Half the side of the 3D box the projection is drawn in. */
  size: number;
  /** Colour by w after the turn (else by height). */
  colorByW: boolean;
  view: View3D;
}

export const DEFAULT_ROTATION4D: Rotation4D = { xy: 0, xz: 0, xw: 0, yz: 0, yw: 0, zw: 0 };
export const DEFAULT_PARAMS4D: ParamRange3D = { uMin: 0, uMax: 2 * Math.PI, vMin: 0, vMax: 2 * Math.PI, tMin: 0, tMax: 2 * Math.PI };

export function createGraph4D(): Graph4DState {
  return {
    version: GRAPH4D_VERSION,
    entries: Array.from({ length: GRAPH4D_MAX_ENTRIES }, () => ({ text: '', visible: true })),
    params: { ...DEFAULT_PARAMS4D },
    rotation: { ...DEFAULT_ROTATION4D },
    projection: 'perspective',
    size: 2,
    colorByW: true,
    view: { ...DEFAULT_VIEW3D },
  };
}

// --- rotation ---

const AXIS: Record<string, number> = { x: 0, y: 1, z: 2, w: 3 };

/** 4 × 4 row-major matrix of a turn by `deg` in one plane (the first axis turns toward the second). */
export function planeRotation(plane: RotationPlane, deg: number): number[] {
  const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const a = AXIS[plane[0]!]!;
  const b = AXIS[plane[1]!]!;
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  m[a * 4 + a] = c;
  m[a * 4 + b] = -s;
  m[b * 4 + a] = s;
  m[b * 4 + b] = c;
  return m;
}

function mul(p: readonly number[], q: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) out[i * 4 + j]! += p[i * 4 + k]! * q[k * 4 + j]!;
  return out;
}

/** The whole turn: xy first, then xz, xw, yz, yw, zw (so later planes act on the turned shape). */
export function rotationMatrix(rot: Rotation4D): number[] {
  let m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (const plane of ROTATION_PLANES) if (rot[plane] !== 0) m = mul(planeRotation(plane, rot[plane]), m);
  return m;
}

// --- projection ---

/** Perspective eye distance on the w axis, in box half-sizes. */
const EYE = 2.5;

/**
 * 4D point (already turned) to 3D, written to out[0..2]; NaN when it has no image (behind the
 * eye, or the pole itself).
 */
export function project4D(x: number, y: number, z: number, w: number, projection: Projection4D, size: number, out: Float64Array): void {
  let s: number;
  if (projection === 'flat') s = 1;
  else if (projection === 'perspective') {
    const d = EYE * size;
    s = w < d ? d / (d - w) : NaN;
  } else {
    const r = Math.hypot(x, y, z, w);
    s = r - w > 1e-12 * Math.max(1, r) ? r / (r - w) : NaN;
  }
  out[0] = x * s;
  out[1] = y * s;
  out[2] = z * s;
}

// --- shapes ---

export type Shape4D =
  | { kind: 'surface'; X: CompiledFn2; Y: CompiledFn2; Z: CompiledFn2; W: CompiledFn2 }
  | { kind: 'curve'; X: CompiledFn; Y: CompiledFn; Z: CompiledFn; W: CompiledFn }
  | { kind: 'edges'; vertices: number[][]; edges: [number, number][] }
  /** Several patches, each (u, v) on its own square → 4D point written to out. */
  | { kind: 'patches'; patches: { uMin: number; uMax: number; vMin: number; vMax: number; at: (u: number, v: number, out: Float64Array) => void }[] };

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

/** "(a, b, c, d)" at the top: its four parts, else null. */
export function quadParts(text: string): string[] | null {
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
      if (depth < 0) return null;
    } else if (c === ',' && depth === 0) {
      parts.push(t.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(t.slice(start, t.length - 1));
  return parts.length === 4 ? parts.map((p) => p.trim()) : null;
}

/** The variables a 4D entry's slider scan skips. */
export const GRAPH4D_VARIABLES = ['x', 'y', 'z', 'w', 'u', 'v', 't'] as const;

const TESSERACT_RE = /^tesseract$/i;
const CALABI_RE = /^calabiyau\s*\((.*)\)$/i;

/** The expressions inside a 4D entry, for the slider scan. */
export function entry4DParts(text: string): string[] {
  const t = text.trim();
  if (t === '' || TESSERACT_RE.test(t)) return [];
  const cy = CALABI_RE.exec(t);
  if (cy) return [cy[1]!];
  return quadParts(t) ?? [t];
}

/** The 16 corners (±1, ±1, ±1, ±1) and the 32 edges joining corners that differ in one place. */
export function tesseract(): Extract<Shape4D, { kind: 'edges' }> {
  const vertices: number[][] = [];
  for (let k = 0; k < 16; k++) vertices.push([0, 1, 2, 3].map((b) => ((k >> b) & 1 ? 1 : -1)));
  const edges: [number, number][] = [];
  for (let k = 0; k < 16; k++) for (let b = 0; b < 4; b++) if (!((k >> b) & 1)) edges.push([k, k | (1 << b)]);
  return { kind: 'edges', vertices, edges };
}

// Complex helpers for calabiyau(n): principal branches.
function cpow(re: number, im: number, p: number): [number, number] {
  if (re === 0 && im === 0) return [0, 0];
  const r = Math.pow(Math.hypot(re, im), p);
  const a = Math.atan2(im, re) * p;
  return [r * Math.cos(a), r * Math.sin(a)];
}

/**
 * The Calabi–Yau cross-section (Hanson 1994): z1^n + z2^n = 1 in C² as n² patches
 * z1 = e^(2πi k1/n) cos(ξ + iθ)^(2/n), z2 = e^(2πi k2/n) sin(ξ + iθ)^(2/n), ξ ∈ [0, π/2],
 * θ ∈ [−1.5, 1.5]; the 4D point is (Re z1, Re z2, Im z1, Im z2).
 */
export function calabiYau(n: number): Extract<Shape4D, { kind: 'patches' }> {
  const patches: Extract<Shape4D, { kind: 'patches' }>['patches'] = [];
  const p = 2 / n;
  for (let k1 = 0; k1 < n; k1++) {
    for (let k2 = 0; k2 < n; k2++) {
      const a1 = (2 * Math.PI * k1) / n;
      const a2 = (2 * Math.PI * k2) / n;
      patches.push({
        uMin: 0,
        uMax: Math.PI / 2,
        vMin: -1.5,
        vMax: 1.5,
        at: (xi, th, out) => {
          // cos(ξ + iθ) = cos ξ cosh θ − i sin ξ sinh θ; sin(ξ + iθ) = sin ξ cosh θ + i cos ξ sinh θ
          const [c1, d1] = cpow(Math.cos(xi) * Math.cosh(th), -Math.sin(xi) * Math.sinh(th), p);
          const [c2, d2] = cpow(Math.sin(xi) * Math.cosh(th), Math.cos(xi) * Math.sinh(th), p);
          out[0] = c1 * Math.cos(a1) - d1 * Math.sin(a1);
          out[2] = c1 * Math.sin(a1) + d1 * Math.cos(a1);
          out[1] = c2 * Math.cos(a2) - d2 * Math.sin(a2);
          out[3] = c2 * Math.sin(a2) + d2 * Math.cos(a2);
        },
      });
    }
  }
  return { kind: 'patches', patches };
}

export function compile4D(text: string, session: MathSession): MathResult<Shape4D> {
  try {
    const t = text.trim();
    if (TESSERACT_RE.test(t)) return { ok: true, value: tesseract() };
    const cy = CALABI_RE.exec(t);
    if (cy) {
      const v = evaluateNodeIn(parseExpression(cy[1]!), session);
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 2 || v > 6) throw new MathError('Domain', 'calabiyau(n) takes a whole n from 2 to 6');
      return { ok: true, value: calabiYau(v) };
    }
    const parts = quadParts(t);
    if (!parts) throw new MathError('Syntax', 'Write a 4D shape as (x, y, z, w) in u and v, or in t');
    const nodes = parts.map((p) => parseExpression(p));
    const usesT = nodes.some((n) => mentions(n, 't'));
    const usesUV = nodes.some((n) => mentions(n, 'u') || mentions(n, 'v'));
    if (usesT && usesUV) throw new MathError('Syntax', 'Use t for a curve or u and v for a surface, not both');
    if (usesT) {
      const [X, Y, Z, W] = nodes.map((n) => compileNodeToFunction(n, { variable: 't', session })) as [CompiledFn, CompiledFn, CompiledFn, CompiledFn];
      return { ok: true, value: { kind: 'curve', X, Y, Z, W } };
    }
    const [X, Y, Z, W] = nodes.map((n) => compileNodeToFunction2(n, { variables: ['u', 'v'], session })) as [CompiledFn2, CompiledFn2, CompiledFn2, CompiledFn2];
    return { ok: true, value: { kind: 'surface', X, Y, Z, W } };
  } catch (e) {
    if (e instanceof MathError) return { ok: false, error: toErrorInfo(e) };
    if (e instanceof RangeError) return { ok: false, error: { kind: 'TooDeep', message: 'Too deep to work out' } };
    throw e;
  }
}

// --- meshes ---

/** The 3D box a 4D graph is drawn in. */
export function range4D(state: Pick<Graph4DState, 'size'>): Range3D {
  const s = state.size;
  return { xMin: -s, xMax: s, yMin: -s, yMax: s, zMin: -s, zMax: s };
}

interface Placer {
  /** Turn, project and store node k (NaN outside the box); w after the turn goes to `w`. */
  put(pts: Float64Array, w: Float64Array, k: number, x: number, y: number, z: number, ww: number): void;
}

function placer(state: Pick<Graph4DState, 'rotation' | 'projection' | 'size'>): Placer {
  const m = rotationMatrix(state.rotation);
  const out = new Float64Array(3);
  const s = state.size;
  return {
    put(pts, w, k, x, y, z, ww) {
      const X = m[0]! * x + m[1]! * y + m[2]! * z + m[3]! * ww;
      const Y = m[4]! * x + m[5]! * y + m[6]! * z + m[7]! * ww;
      const Z = m[8]! * x + m[9]! * y + m[10]! * z + m[11]! * ww;
      const W = m[12]! * x + m[13]! * y + m[14]! * z + m[15]! * ww;
      project4D(X, Y, Z, W, state.projection, s, out);
      const inside =
        Number.isFinite(out[0]!) && Number.isFinite(out[1]!) && Number.isFinite(out[2]!) && Number.isFinite(W) &&
        Math.abs(out[0]!) <= s && Math.abs(out[1]!) <= s && Math.abs(out[2]!) <= s;
      pts[3 * k] = inside ? out[0]! : NaN;
      pts[3 * k + 1] = inside ? out[1]! : NaN;
      pts[3 * k + 2] = inside ? out[2]! : NaN;
      w[k] = inside ? W : NaN;
    },
  };
}

function finish(mesh: Mesh3D, w: Float64Array, colorByW: boolean, entry: number): Mesh3D {
  const m: Mesh3D = { ...mesh, entry };
  if (!colorByW) return m;
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of w) {
    if (!Number.isFinite(x)) continue;
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return lo <= hi ? { ...m, w, wMap: 'ramp', wMin: lo, wMax: hi } : { ...m, w, wMap: 'ramp' };
}

/** Pieces each edge of an edge shape is cut into, so a stereographic edge can bend. */
const EDGE_STEPS = 16;

/**
 * The 3D meshes of a 4D shape after the turn and projection (one per patch; one for the rest),
 * ready for frame3D. Each carries its w per node when coloured by w, and `entry` for its colour.
 */
export function meshes4D(shape: Shape4D, state: Pick<Graph4DState, 'rotation' | 'projection' | 'size' | 'params' | 'colorByW'>, entry: number, n = 40): Mesh3D[] {
  const cells = Math.max(2, Math.min(MESH_MAX, Math.floor(n)));
  const P = placer(state);
  const params = state.params;
  if (shape.kind === 'curve') {
    const steps = cells * 10;
    const pts = new Float64Array((steps + 1) * 3);
    const w = new Float64Array(steps + 1);
    for (let k = 0; k <= steps; k++) {
      const t = params.tMin + ((params.tMax - params.tMin) * k) / steps;
      P.put(pts, w, k, shape.X(t), shape.Y(t), shape.Z(t), shape.W(t));
    }
    return [finish({ pts, nu: steps, nv: 0 }, w, state.colorByW, entry)];
  }
  if (shape.kind === 'edges') {
    // One polyline; a NaN node between edges breaks it.
    const per = EDGE_STEPS + 2;
    const count = shape.edges.length * per;
    const pts = new Float64Array(count * 3);
    const w = new Float64Array(count);
    let k = 0;
    for (const [a, b] of shape.edges) {
      const A = shape.vertices[a]!;
      const B = shape.vertices[b]!;
      for (let s = 0; s <= EDGE_STEPS; s++) {
        const f = s / EDGE_STEPS;
        P.put(pts, w, k++, A[0]! + (B[0]! - A[0]!) * f, A[1]! + (B[1]! - A[1]!) * f, A[2]! + (B[2]! - A[2]!) * f, A[3]! + (B[3]! - A[3]!) * f);
      }
      pts[3 * k] = NaN;
      w[k] = NaN;
      k++;
    }
    return [finish({ pts, nu: count - 1, nv: 0 }, w, state.colorByW, entry)];
  }
  if (shape.kind === 'patches') {
    // n² patches share one mesh's worth of cells, so a frame costs what one surface does.
    const pc = Math.max(6, Math.round(cells / Math.sqrt(shape.patches.length)));
    const at = new Float64Array(4);
    const meshes = shape.patches.map((patch) => {
      const count = (pc + 1) * (pc + 1);
      const pts = new Float64Array(count * 3);
      const w = new Float64Array(count);
      for (let i = 0; i <= pc; i++) {
        for (let j = 0; j <= pc; j++) {
          patch.at(patch.uMin + ((patch.uMax - patch.uMin) * i) / pc, patch.vMin + ((patch.vMax - patch.vMin) * j) / pc, at);
          P.put(pts, w, i * (pc + 1) + j, at[0]!, at[1]!, at[2]!, at[3]!);
        }
      }
      return { pts, w, mesh: { pts, nu: pc, nv: pc } as Mesh3D };
    });
    // One colour scale across all patches.
    if (!state.colorByW) return meshes.map((m) => ({ ...m.mesh, entry }));
    let lo = Infinity;
    let hi = -Infinity;
    for (const m of meshes) for (const x of m.w) if (Number.isFinite(x)) (lo = Math.min(lo, x)), (hi = Math.max(hi, x));
    return meshes.map((m) => ({ ...m.mesh, entry, w: m.w, wMap: 'ramp' as const, ...(lo <= hi ? { wMin: lo, wMax: hi } : {}) }));
  }
  const count = (cells + 1) * (cells + 1);
  const pts = new Float64Array(count * 3);
  const w = new Float64Array(count);
  for (let i = 0; i <= cells; i++) {
    for (let j = 0; j <= cells; j++) {
      const u = params.uMin + ((params.uMax - params.uMin) * i) / cells;
      const v = params.vMin + ((params.vMax - params.vMin) * j) / cells;
      P.put(pts, w, i * (cells + 1) + j, shape.X(u, v), shape.Y(u, v), shape.Z(u, v), shape.W(u, v));
    }
  }
  return [finish({ pts, nu: cells, nv: cells }, w, state.colorByW, entry)];
}

// --- turning ---

/** Auto-turn: degrees per second in xw, yw and zw (different, so the shape never repeats quickly). */
export const AUTO_TURN_RATES: Readonly<Partial<Rotation4D>> = { xw: 24, yw: 15, zw: 9 };

/** Advance the auto-turn by `dtMs` (a gap over 100 ms counts as 100 ms); angles stay in 0..360. */
export function autoTurn(rot: Rotation4D, dtMs: number, speed = 1): Rotation4D {
  if (!(dtMs > 0) || !(speed > 0)) return rot;
  const dt = Math.min(dtMs, 100) / 1000;
  const next = { ...rot };
  for (const plane of ROTATION_PLANES) {
    const rate = AUTO_TURN_RATES[plane];
    if (rate) next[plane] = wrapDeg(rot[plane] + rate * dt * speed);
  }
  return next;
}

function wrapDeg(d: number): number {
  return ((d % 360) + 360) % 360;
}

// --- gallery ---

export interface Gallery4DItem {
  name: string;
  /** Up to three entries. */
  entries: string[];
  hint: string;
  projection: Projection4D;
  rotation?: Partial<Rotation4D>;
  params?: Partial<ParamRange3D>;
  size?: number;
}

/** Ready-made 4D shapes. Each one sets the entries, projection, turn and box. */
export const GRAPH4D_GALLERY: readonly Gallery4DItem[] = [
  {
    name: 'Tesseract (4D cube)',
    entries: ['tesseract'],
    hint: 'A cube of cubes: the small inner cube is the far side in w. Turn xw and watch it come through to the outside.',
    projection: 'perspective',
    rotation: { xw: 20, yw: 10 },
    size: 2,
  },
  {
    name: '3-sphere: Hopf fibres',
    entries: [
      '(cos(t)/sqrt(2), sin(t)/sqrt(2), cos(t)/sqrt(2), sin(t)/sqrt(2))',
      '(cos(t)/sqrt(2), sin(t)/sqrt(2), cos(t + 2pi/3)/sqrt(2), sin(t + 2pi/3)/sqrt(2))',
      '(cos(t)/sqrt(2), sin(t)/sqrt(2), cos(t + 4pi/3)/sqrt(2), sin(t + 4pi/3)/sqrt(2))',
    ],
    hint: 'Three great circles of the 3-sphere, each a Hopf fibre. Seen stereographically they are round circles, and every pair links once. Turn xw to watch them pass through each other without touching.',
    projection: 'stereographic',
    size: 3.5,
  },
  {
    name: 'Clifford torus',
    entries: ['(cos(u)/sqrt(2), sin(u)/sqrt(2), cos(v)/sqrt(2), sin(v)/sqrt(2))'],
    hint: 'A flat torus inside the 3-sphere. Stereographic view shows a ring torus; turn xw and it turns inside out.',
    projection: 'stereographic',
    rotation: { xw: 25 },
    size: 3,
  },
  {
    name: 'Klein bottle (no self-crossing in 4D)',
    // The figure-8 Klein bottle in x, y, z, lifted by w = cos v: it crosses itself in 3D along
    // the circle where v = 0 and v = π meet, and there w is +1 on one sheet and −1 on the other.
    entries: ['((2 + cos(u/2)sin(v) - sin(u/2)sin(2v))cos(u), (2 + cos(u/2)sin(v) - sin(u/2)sin(2v))sin(u), sin(u/2)sin(v) + cos(u/2)sin(2v), cos(v))'],
    hint: 'In 3D a Klein bottle must pass through itself; in 4D it does not. Colour is w: where the surface seems to cross, one sheet is at one end of the colour scale and the other at the far end.',
    projection: 'flat',
    size: 3.5,
  },
  {
    name: 'Calabi–Yau cross-section',
    entries: ['calabiyau(5)'],
    hint: 'The string-theory picture: z1⁵ + z2⁵ = 1, a slice of a 6D Calabi–Yau space, as 25 patches. Turn zw to mix the two imaginary parts.',
    projection: 'flat',
    rotation: { zw: 45 },
    size: 2,
  },
];

/** Apply a gallery item to a 4D graph (its view and colour choice are kept). */
export function applyGallery4D(state: Graph4DState, item: Gallery4DItem): Graph4DState {
  return {
    ...state,
    entries: Array.from({ length: GRAPH4D_MAX_ENTRIES }, (_, k) => ({ text: item.entries[k] ?? '', visible: true })),
    projection: item.projection,
    rotation: { ...DEFAULT_ROTATION4D, ...(item.rotation ?? {}) },
    params: { ...DEFAULT_PARAMS4D, ...(item.params ?? {}) },
    size: item.size ?? state.size,
  };
}

// --- storage ---

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

/** Read a stored 4D graph; anything bad (or a newer version) falls back to the defaults. */
export function parseGraph4D(v: unknown): Graph4DState {
  const fresh = createGraph4D();
  if (typeof v !== 'object' || v === null) return fresh;
  const o = v as Record<string, unknown>;
  if (o['version'] !== GRAPH4D_VERSION) return fresh;
  const entries = fresh.entries.map((b, k) => {
    const e = Array.isArray(o['entries']) ? (o['entries'][k] as Record<string, unknown> | undefined) : undefined;
    if (!e || typeof e !== 'object') return b;
    return { text: typeof e['text'] === 'string' ? e['text'].slice(0, 500) : '', visible: e['visible'] !== false };
  });
  const p = (o['params'] ?? {}) as Record<string, unknown>;
  const params: ParamRange3D = {
    uMin: num(p['uMin'], fresh.params.uMin), uMax: num(p['uMax'], fresh.params.uMax),
    vMin: num(p['vMin'], fresh.params.vMin), vMax: num(p['vMax'], fresh.params.vMax),
    tMin: num(p['tMin'], fresh.params.tMin), tMax: num(p['tMax'], fresh.params.tMax),
  };
  const paramsOk = params.uMax > params.uMin && params.vMax > params.vMin && params.tMax > params.tMin;
  const r = (o['rotation'] ?? {}) as Record<string, unknown>;
  const rotation = Object.fromEntries(ROTATION_PLANES.map((pl) => [pl, wrapDeg(num(r[pl], 0))])) as unknown as Rotation4D;
  const projection = PROJECTIONS_4D.includes(o['projection'] as Projection4D) ? (o['projection'] as Projection4D) : fresh.projection;
  const size = num(o['size'], fresh.size);
  const pv = (o['view'] ?? {}) as Record<string, unknown>;
  const view = {
    yaw: num(pv['yaw'], fresh.view.yaw),
    pitch: Math.max(-89, Math.min(89, num(pv['pitch'], fresh.view.pitch))),
    zoom: Math.max(0.2, Math.min(8, num(pv['zoom'], fresh.view.zoom))),
  };
  return {
    version: GRAPH4D_VERSION,
    entries,
    params: paramsOk ? params : fresh.params,
    rotation,
    projection,
    size: size > 0 && size <= 1e6 ? size : fresh.size,
    colorByW: o['colorByW'] !== false,
    view,
  };
}
