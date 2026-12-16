// packages/forge-sdk/src/math/graph2.ts
// Graphing 2 (M-40, F-39): what a function-mode graph entry can be besides y = f(x).
//   y = f(x), f(x)          a function (as before)
//   F(x, y) = G(x, y)        an implicit curve, drawn by marching squares (AC-229)
//   y > f(x), x^2 + y^2 ≤ 4  an inequality: the region is shaded, the edge dashed when strict (AC-230)
//   (2, 3), [(0, 0), (1, 2)] points (AC-232)
// plus sliders for the free names in the entries (AC-231). Pure: no canvas, no DOM, so the web
// canvas and the phone SVG draw the same shapes.

import type { MathNode } from './ast';
import { COLLECTION_FUNCTIONS } from './collections';
import { compileNodeToFunction, compileNodeToFunction2, type CompiledFn, type CompiledFn2 } from './compile';
import { MathError, toErrorInfo } from './errors';
import { SPECIAL_FORMS, evaluateMath, evaluateNodeIn, type MathResult, type MathSession } from './evaluate';
import { slopeAt } from './analyse';
import { hasOwn, lookupConstant, lookupFunction } from './functions';
import { parseExpression } from './parser';
import { sampleFunction, type PlotSegment, type PlotWindow } from './plot';
import { toReal } from './values';

export type RelationOp = '=' | '<' | '<=' | '>' | '>=';

export interface Relation {
  lhs: string;
  op: RelationOp;
  rhs: string;
}

/**
 * Split "lhs op rhs" at its one top-level =, <, <=, >, >=, ≤ or ≥ (outside brackets). "==",
 * "!=" and "->" are left alone. Null when there is no such operator.
 */
export function splitRelation(text: string): Relation | null {
  let depth = 0;
  let found: { at: number; len: number; op: RelationOp } | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (depth !== 0) continue;
    const next = text[i + 1];
    let op: RelationOp | null = null;
    let len = 1;
    if (c === '≤') op = '<=';
    else if (c === '≥') op = '>=';
    else if (c === '<' || c === '>') {
      if (c === '>' && text[i - 1] === '-') continue; // -> converts units
      op = next === '=' ? (`${c}=` as RelationOp) : c;
      len = next === '=' ? 2 : 1;
    } else if (c === '=') {
      if (next === '=' || text[i - 1] === '=' || text[i - 1] === '!' || text[i - 1] === '<' || text[i - 1] === '>') continue;
      op = '=';
    }
    if (op) {
      if (found) throw new MathError('Syntax', 'Use one =, <, >, ≤ or ≥ per entry');
      found = { at: i, len, op };
      i += len - 1;
    }
  }
  if (!found) return null;
  const lhs = text.slice(0, found.at).trim();
  const rhs = text.slice(found.at + found.len).trim();
  if (lhs === '' || rhs === '') throw new MathError('Syntax', 'Something is missing on one side');
  return { lhs, op: found.op, rhs };
}

/** "xy" and "yx" mean x·y in a graph entry, as on graphing calculators. */
function splitXY(node: MathNode): MathNode {
  switch (node.type) {
    case 'name':
      if (/^[xy]{2,}$/.test(node.name)) {
        return [...node.name].map((n): MathNode => ({ type: 'name', name: n, pos: node.pos })).reduce((a, b) => ({ type: 'binary', op: '*', left: a, right: b }));
      }
      return node;
    case 'neg':
      return { ...node, arg: splitXY(node.arg) };
    case 'postfix':
      return { ...node, arg: splitXY(node.arg) };
    case 'binary':
      return { ...node, left: splitXY(node.left), right: splitXY(node.right) };
    case 'call':
      return { ...node, args: node.args.map(splitXY) };
    case 'list':
      return { ...node, items: node.items.map(splitXY) };
    case 'index':
      return { ...node, target: splitXY(node.target), index: splitXY(node.index) };
    case 'num':
      return node;
  }
}

function parse(text: string): MathNode {
  return splitXY(parseExpression(text));
}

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

const isName = (n: MathNode, name: string) => n.type === 'name' && n.name === name;

// --- entry shapes ---

export type EntryShape =
  | { kind: 'function'; f: CompiledFn }
  | { kind: 'implicit'; F: CompiledFn2 }
  /** yForm: y op f(x), shaded between the curve and the window edge. */
  | { kind: 'inequality'; F: CompiledFn2; op: Exclude<RelationOp, '='>; yForm?: { f: CompiledFn; above: boolean } }
  | { kind: 'points'; xs: number[]; ys: number[] }
  /** u(n) = … (AC-254): its terms over the graph's n range. */
  | { kind: 'sequence'; terms: SequenceTerms }
  /** y' = f(x, y) (AC-237, M-41): a slope field, plus the solution through each start (AC-238). */
  | { kind: 'slopefield'; F: CompiledFn2; starts: { xs: number[]; ys: number[] } };

/** Most points one entry may list. */
export const ENTRY_POINTS_MAX = 1000;

function isPointsText(text: string): boolean {
  return /^\[?\s*\(/.test(text) && /\)\s*\]?$/.test(text) && topLevelComma(text.replace(/^\[\s*/, '').replace(/\s*\]$/, ''));
}

// A "(a, b)" has a comma at depth 1 of its first bracket.
function topLevelComma(text: string): boolean {
  let depth = 0;
  for (const c of text) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 1) return true;
  }
  return false;
}

function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === sep && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim());
}

function parsePoints(text: string, session: MathSession): { xs: number[]; ys: number[] } {
  const body = text.trim().replace(/^\[/, '').replace(/\]$/, '');
  const tuples = splitTop(body, ',');
  if (tuples.length > ENTRY_POINTS_MAX) throw new MathError('Arguments', `At most ${ENTRY_POINTS_MAX} points in one entry`);
  const xs: number[] = [];
  const ys: number[] = [];
  tuples.forEach((t, k) => {
    if (!/^\(.*\)$/.test(t)) throw new MathError('Syntax', `Point ${k + 1} should look like (x, y)`);
    const parts = splitTop(t.slice(1, -1), ',');
    if (parts.length !== 2) throw new MathError('Syntax', `Point ${k + 1} needs two numbers, (x, y)`);
    const [x, y] = parts.map((p, j) => {
      const r = evaluateMath(p, { session });
      if (!r.ok) throw new MathError(r.error.kind, `Point ${k + 1}: ${r.error.message}`);
      return toReal(r.value, `Point ${k + 1} ${j === 0 ? 'x' : 'y'}`);
    }) as [number, number];
    xs.push(x);
    ys.push(y);
  });
  return { xs, ys };
}

// --- differential equations (M-41, AC-237/238) ---

const ODE_HEAD = /^(?:y'|y′|dy\s*\/\s*dx)\s*=(?!=)/;

/** "y' = f(x, y)" or "dy/dx = f(x, y)", optionally "; (x0, y0), (x1, y1)". */
export function splitOde(text: string): { rhs: string; starts: string } | null {
  const t = text.trim();
  const m = ODE_HEAD.exec(t);
  if (!m) return null;
  const segs = splitTop(t.slice(m[0].length), ';');
  if (segs.length > 2) throw new MathError('Syntax', "Write y' = f(x, y); (x0, y0) with one ';'");
  return { rhs: segs[0]!, starts: segs[1] ?? '' };
}

/** f(x, y) of y' = f(x, y) as a function of two numbers; xy means x·y. */
export function compileOdeRhs(text: string, session: MathSession): CompiledFn2 {
  return compileNodeToFunction2(parse(text), { session });
}

/** Most solution curves one slope-field entry draws. */
export const ODE_STARTS_MAX = 10;

function parseStarts(text: string, session: MathSession): { xs: number[]; ys: number[] } {
  if (!isPointsText(text)) throw new MathError('Syntax', 'After ; give starting points like (0, 1)');
  const p = parsePoints(text, session);
  if (p.xs.length > ODE_STARTS_MAX) throw new MathError('Arguments', `At most ${ODE_STARTS_MAX} starting points`);
  return p;
}

/** What a function-mode entry is, compiled against the session (with slider values). */
export function compileEntry(text: string, session: MathSession, range: SequenceRange = DEFAULT_SEQUENCE_RANGE): MathResult<EntryShape> {
  try {
    const t = text.trim();
    if (isSequenceText(t)) return { ok: true, value: { kind: 'sequence', terms: sequenceTerms(t, range, session) } };
    const ode = splitOde(t);
    if (ode) {
      const F = compileOdeRhs(ode.rhs, session);
      const starts = ode.starts === '' ? { xs: [], ys: [] } : parseStarts(ode.starts, session);
      return { ok: true, value: { kind: 'slopefield', F, starts } };
    }
    if (isPointsText(t)) return { ok: true, value: { kind: 'points', ...parsePoints(t, session) } };
    const rel = splitRelation(t);
    if (!rel) return { ok: true, value: { kind: 'function', f: compileNodeToFunction(parse(t), { session }) } };
    const l = parse(rel.lhs);
    const r = parse(rel.rhs);
    const F2 = compileNodeToFunction2({ type: 'binary', op: '-', left: l, right: r }, { session });
    // y = f(x) and f(x) = y are plain functions.
    const yLeft = isName(l, 'y') && !mentions(r, 'y');
    const yRight = isName(r, 'y') && !mentions(l, 'y');
    if (rel.op === '=') {
      if (yLeft) return { ok: true, value: { kind: 'function', f: compileNodeToFunction(r, { session }) } };
      if (yRight) return { ok: true, value: { kind: 'function', f: compileNodeToFunction(l, { session }) } };
      return { ok: true, value: { kind: 'implicit', F: F2 } };
    }
    const op = rel.op;
    if (yLeft || yRight) {
      const f = compileNodeToFunction(yLeft ? r : l, { session });
      // y > f  or  f < y: shade above.
      const greater = op === '>' || op === '>=';
      return { ok: true, value: { kind: 'inequality', F: F2, op, yForm: { f, above: yLeft ? greater : !greater } } };
    }
    return { ok: true, value: { kind: 'inequality', F: F2, op } };
  } catch (e) {
    if (e instanceof MathError) return { ok: false, error: toErrorInfo(e) };
    if (e instanceof RangeError) return { ok: false, error: { kind: 'TooDeep', message: 'Too deep to work out' } };
    throw e;
  }
}

/** Strict inequalities draw a dashed edge. */
export function isStrict(shape: EntryShape): boolean {
  return shape.kind === 'inequality' && (shape.op === '<' || shape.op === '>');
}

// --- implicit curves: marching squares ---

export interface GridOptions {
  /** Grid cells across; default 160. */
  nx?: number;
  /** Grid cells down; default 120. */
  ny?: number;
}

/**
 * The curve F(x, y) = 0 in the window as polylines. Crossings on cell edges are placed by
 * linear interpolation and then up to eight regula-falsi steps; saddle cells are split by the value
 * at the centre; a sign change across a pole (|F| grows at the crossing, as in 1/x = 0) is not
 * drawn. Segments that share a grid edge are joined.
 */
export function implicitSegments(F: CompiledFn2, win: PlotWindow, opts: GridOptions = {}): PlotSegment[] {
  const nx = Math.max(4, Math.floor(opts.nx ?? 160));
  const ny = Math.max(4, Math.floor(opts.ny ?? 120));
  const dx = (win.xMax - win.xMin) / nx;
  const dy = (win.yMax - win.yMin) / ny;
  const W = nx + 1;
  const v = new Float64Array(W * (ny + 1));
  for (let j = 0; j <= ny; j++) {
    const y = win.yMin + j * dy;
    for (let i = 0; i <= nx; i++) v[j * W + i] = F(win.xMin + i * dx, y);
  }
  const X = (i: number) => win.xMin + i * dx;
  const Y = (j: number) => win.yMin + j * dy;

  // Crossing on a grid edge, keyed by edge id (2·node for the edge going right, 2·node + 1 up).
  const pts = new Map<number, [number, number] | null>();
  const crossing = (key: number): [number, number] | null => {
    const hit = pts.get(key);
    if (hit !== undefined) return hit;
    const node = key >> 1;
    const i = node % W;
    const j = (node - i) / W;
    const up = (key & 1) === 1;
    const ax = X(i);
    const ay = Y(j);
    const bx = up ? ax : X(i + 1);
    const by = up ? Y(j + 1) : ay;
    let fa = v[node]!;
    let fb = v[up ? node + W : node + 1]!;
    let lo = 0;
    let hi = 1;
    let s = fa / (fa - fb);
    let side = 0;
    // Illinois regula falsi: halve the stale end's value so both ends keep moving.
    for (let k = 0; k < 8; k++) {
      const fs = F(ax + (bx - ax) * s, ay + (by - ay) * s);
      if (!Number.isFinite(fs) || fs === 0) break;
      if (fs > 0 === fa > 0) {
        lo = s;
        fa = fs;
        if (side === -1) fb /= 2;
        side = -1;
      } else {
        hi = s;
        fb = fs;
        if (side === 1) fa /= 2;
        side = 1;
      }
      s = lo + (hi - lo) * (fa / (fa - fb));
      if (hi - lo < 1e-12) break;
    }
    const p: [number, number] = [ax + (bx - ax) * s, ay + (by - ay) * s];
    const fp = F(p[0], p[1]);
    const ok = Number.isFinite(fp) && Math.abs(fp) <= Math.max(Math.abs(v[node]!), Math.abs(v[up ? node + W : node + 1]!));
    const out = ok ? p : null;
    pts.set(key, out);
    return out;
  };

  // Links between edge keys, two per crossing at most.
  const links = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    if (!crossing(a) || !crossing(b)) return;
    (links.get(a) ?? links.set(a, []).get(a)!).push(b);
    (links.get(b) ?? links.set(b, []).get(b)!).push(a);
  };

  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const n00 = j * W + i;
      const v00 = v[n00]!;
      const v10 = v[n00 + 1]!;
      const v01 = v[n00 + W]!;
      const v11 = v[n00 + W + 1]!;
      if (!(Number.isFinite(v00) && Number.isFinite(v10) && Number.isFinite(v01) && Number.isFinite(v11))) continue;
      const code = (v00 > 0 ? 1 : 0) | (v10 > 0 ? 2 : 0) | (v11 > 0 ? 4 : 0) | (v01 > 0 ? 8 : 0);
      if (code === 0 || code === 15) continue;
      const bottom = 2 * n00;
      const top = 2 * (n00 + W);
      const left = 2 * n00 + 1;
      const right = 2 * (n00 + 1) + 1;
      const edges: number[] = [];
      if (v00 > 0 !== v10 > 0) edges.push(bottom);
      if (v10 > 0 !== v11 > 0) edges.push(right);
      if (v01 > 0 !== v11 > 0) edges.push(top);
      if (v00 > 0 !== v01 > 0) edges.push(left);
      if (edges.length === 2) link(edges[0]!, edges[1]!);
      else if (edges.length === 4) {
        const centre = F(X(i) + dx / 2, Y(j) + dy / 2);
        if (centre > 0 === v00 > 0) {
          link(bottom, right);
          link(top, left);
        } else {
          link(bottom, left);
          link(right, top);
        }
      }
    }
  }

  // Walk the links into polylines.
  const out: PlotSegment[] = [];
  const used = new Set<string>();
  const edgeId = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
  const walk = (start: number) => {
    const line: number[] = [...crossing(start)!];
    let prev = -1;
    let cur = start;
    for (;;) {
      const next = (links.get(cur) ?? []).find((n) => n !== prev && !used.has(edgeId(cur, n)));
      if (next === undefined) break;
      used.add(edgeId(cur, next));
      line.push(...crossing(next)!);
      prev = cur;
      cur = next;
      if (cur === start) break;
    }
    if (line.length >= 4) out.push(line);
  };
  // Open ends first (one link), then closed loops.
  for (const [k, l] of links) if (l.length === 1 && l.some((n) => !used.has(edgeId(k, n)))) walk(k);
  for (const [k, l] of links) if (l.some((n) => !used.has(edgeId(k, n)))) walk(k);
  return out;
}

// --- inequalities: shading ---

export interface Fill {
  /** Closed polygons, x0, y0, x1, y1, … (y > f(x) forms). */
  polygons: number[][];
  /** Rectangles from the grid (two-variable forms), already merged along each row. */
  rects: { x0: number; y0: number; x1: number; y1: number }[];
}

function holds(op: Exclude<RelationOp, '='>, v: number): boolean {
  return op === '<' ? v < 0 : op === '<=' ? v <= 0 : op === '>' ? v > 0 : v >= 0;
}

/** The shaded region of an inequality inside the plot window */
export function inequalityFill(shape: Extract<EntryShape, { kind: 'inequality' }>, win: PlotWindow, opts: GridOptions & { samples?: number } = {}): Fill {
  if (shape.yForm) {
    const h = win.yMax - win.yMin;
    const edge = shape.yForm.above ? win.yMax + h : win.yMin - h;
    const clamp = (y: number) => Math.max(win.yMin - h, Math.min(win.yMax + h, y));
    const polygons = sampleFunction(shape.yForm.f, win, { samples: opts.samples ?? 600 })
      .filter((s) => s.length >= 4)
      .map((s) => {
        const poly: number[] = [];
        for (let k = 0; k < s.length; k += 2) poly.push(s[k]!, clamp(s[k + 1]!));
        poly.push(s[s.length - 2]!, edge, s[0]!, edge);
        return poly;
      });
    return { polygons, rects: [] };
  }
  const nx = Math.max(4, Math.floor((opts.nx ?? 160) * 2));
  const ny = Math.max(4, Math.floor((opts.ny ?? 120) * 2));
  const dx = (win.xMax - win.xMin) / nx;
  const dy = (win.yMax - win.yMin) / ny;
  const rects: Fill['rects'] = [];
  for (let j = 0; j < ny; j++) {
    const y0 = win.yMin + j * dy;
    const yc = y0 + dy / 2;
    let start = -1;
    for (let i = 0; i <= nx; i++) {
      const inside = i < nx && holds(shape.op, shape.F(win.xMin + (i + 0.5) * dx, yc));
      if (inside && start < 0) start = i;
      if (!inside && start >= 0) {
        rects.push({ x0: win.xMin + start * dx, y0, x1: win.xMin + i * dx, y1: y0 + dy });
        start = -1;
      }
    }
  }
  return { polygons: [], rects };
}

// --- sliders ---

export interface GraphSlider {
  name: string;
  value: number;
  min: number;
  max: number;
  step: number;
}

export const GRAPH_MAX_SLIDERS = 8;

const NAME_RE = /^[A-Za-z_Ͱ-Ͽ][A-Za-z0-9_Ͱ-Ͽ]*$/;

/** A slider as stored, or null when any part is unusable. */
export function validSlider(v: unknown): GraphSlider | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const n = (k: string) => (typeof o[k] === 'number' && Number.isFinite(o[k]) ? (o[k] as number) : NaN);
  const s = { name: o['name'], value: n('value'), min: n('min'), max: n('max'), step: n('step') };
  if (typeof s.name !== 'string' || !NAME_RE.test(s.name) || s.name.length > 20) return null;
  if (!(s.min < s.max) || !(s.step > 0) || Number.isNaN(s.value)) return null;
  return { name: s.name, value: Math.min(s.max, Math.max(s.min, s.value)), min: s.min, max: s.max, step: s.step };
}

/** One sweep from min to max takes this long at speed 1 (round 2, item 23 step 5a). */
export const SLIDER_SWEEP_MS = 4000;
export const SLIDER_SPEEDS = [0.25, 0.5, 1, 2, 4] as const;

/**
 * One frame of a playing slider: move by `dtMs` at `speed` sweeps per 4 s, bouncing off min and
 * max (dir flips there). A frame gap over 100 ms (a stalled or hidden tab) counts as 100 ms, so
 * the value never jumps.
 */
export function stepSlider(s: GraphSlider, dir: 1 | -1, dtMs: number, speed = 1): { value: number; dir: 1 | -1 } {
  const span = s.max - s.min;
  if (!(span > 0) || !(speed > 0) || !(dtMs > 0)) return { value: s.value, dir };
  let d: 1 | -1 = dir;
  let value = s.value + d * span * (Math.min(dtMs, 100) / SLIDER_SWEEP_MS) * speed;
  // At most a few bounces even at top speed; the loop keeps it exact for any step.
  for (let k = 0; k < 8 && (value > s.max || value < s.min); k++) {
    if (value > s.max) {
      value = 2 * s.max - value;
      d = -1;
    } else {
      value = 2 * s.min - value;
      d = 1;
    }
  }
  return { value: Math.min(s.max, Math.max(s.min, value)), dir: d };
}

/** A slider with a fresh name: value 1 on −10 to 10, step 0.1. */
export function defaultSlider(name: string): GraphSlider {
  return { name, value: 1, min: -10, max: 10, step: 0.1 };
}

/**
 * Names an entry uses that nothing defines: not the graph's variables, a constant, a built-in,
 * a session variable or function, or the counter of sum/prod/deriv/…; in order of first use.
 */
export function freeNames(text: string, variables: readonly string[], session: MathSession): string[] {
  const t = text.trim();
  if (t === '') return [];
  const out: string[] = [];
  const add = (name: string, bound: ReadonlySet<string>) => {
    if (bound.has(name) || variables.includes(name) || name === 'ans') return;
    if (lookupConstant(name) !== undefined || hasOwn(session.vars, name) || hasOwn(session.fns, name)) return;
    if (!NAME_RE.test(name) || out.includes(name)) return;
    out.push(name);
  };
  const walk = (node: MathNode, bound: ReadonlySet<string>): void => {
    switch (node.type) {
      case 'name':
        add(node.name, bound);
        return;
      case 'num':
        return;
      case 'neg':
      case 'postfix':
        walk(node.arg, bound);
        return;
      case 'binary':
        walk(node.left, bound);
        walk(node.right, bound);
        return;
      case 'list':
        node.items.forEach((a) => walk(a, bound));
        return;
      case 'index':
        walk(node.target, bound);
        walk(node.index, bound);
        return;
      case 'call': {
        const known = lookupFunction(node.name) !== undefined || hasOwn(session.fns, node.name) || hasOwn(COLLECTION_FUNCTIONS, node.name);
        if (hasOwn(SPECIAL_FORMS, node.name)) {
          const counter = node.args[1];
          const inner = counter?.type === 'name' ? new Set([...bound, counter.name]) : new Set(bound);
          // odesolve(f, x, y | [y, v], …): the unknowns are bound too.
          const unknowns = node.name === 'odesolve' ? node.args[2] : undefined;
          if (unknowns?.type === 'name') inner.add(unknowns.name);
          if (unknowns?.type === 'list') unknowns.items.forEach((u) => u.type === 'name' && inner.add(u.name));
          node.args.forEach((a, k) => ((k === 1 && a.type === 'name') || (unknowns !== undefined && k === 2) ? undefined : walk(a, inner)));
          return;
        }
        // a(x + 1) with an unknown a is a times (x + 1).
        if (!known && node.args.length === 1) add(node.name, bound);
        node.args.forEach((a) => walk(a, bound));
        return;
      }
    }
  };
  // In a sequence, u(n − 1) is a term, not u times (n − 1).
  const walkSeq = (node: MathNode, name: string, bound: ReadonlySet<string>): void => {
    if (node.type === 'call') {
      if (node.name !== name) walk({ ...node, args: [] }, bound);
      node.args.forEach((a) => walkSeq(a, name, bound));
      return;
    }
    if (node.type === 'binary') {
      walkSeq(node.left, name, bound);
      walkSeq(node.right, name, bound);
      return;
    }
    if (node.type === 'neg' || node.type === 'postfix') {
      walkSeq(node.arg, name, bound);
      return;
    }
    walk(node, bound);
  };
  const parts: string[] = [];
  try {
    if (isSequenceText(t)) {
      const segs = splitTop(t, ';');
      const head = SEQ_HEAD.exec(segs[0]!)!;
      walkSeq(parse(segs[0]!.slice(head[0].length)), head[1]!, new Set(['n']));
      for (const p of segs.slice(1)) {
        const eq = p.indexOf('=');
        if (eq > 0) walk(parse(p.slice(eq + 1)), new Set());
      }
      return out;
    }
    const ode = splitOde(t);
    if (ode) {
      parts.push(ode.rhs);
      if (ode.starts !== '') {
        for (const tuple of splitTop(ode.starts.replace(/^\[/, '').replace(/\]$/, ''), ',')) parts.push(...splitTop(tuple.slice(1, -1), ','));
      }
    } else if (isPointsText(t)) {
      for (const tuple of splitTop(t.replace(/^\[/, '').replace(/\]$/, ''), ',')) parts.push(...splitTop(tuple.slice(1, -1), ','));
    } else {
      const rel = splitRelation(t);
      if (rel) parts.push(rel.lhs, rel.rhs);
      else parts.push(t);
    }
    for (const p of parts) walk(parse(p), new Set());
  } catch {
    return out; // a typo: the entry shows its own error
  }
  return out;
}

// --- sequences (M-40 part 2, AC-254) ---

export interface SequenceRange {
  nMin: number;
  nMax: number;
}

export const DEFAULT_SEQUENCE_RANGE: SequenceRange = { nMin: 1, nMax: 20 };
/** Most terms one sequence lists. */
export const SEQUENCE_MAX_TERMS = 1000;

export function validSequenceRange(v: unknown): SequenceRange | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const a = o['nMin'];
  const b = o['nMax'];
  if (typeof a !== 'number' || typeof b !== 'number' || !Number.isInteger(a) || !Number.isInteger(b)) return null;
  if (b < a || b - a + 1 > SEQUENCE_MAX_TERMS || Math.abs(a) > 1e6 || Math.abs(b) > 1e6) return null;
  return { nMin: a, nMax: b };
}

const SEQ_HEAD = /^([A-Za-z_][A-Za-z0-9_]*)\(\s*n\s*\)\s*=(?!=)/;

/** True when the entry text defines a sequence: "u(n) = …". */
export function isSequenceText(text: string): boolean {
  return SEQ_HEAD.test(text.trim());
}

// u(e) → __terms[e − offset]: the terms computed so far, indexed from 1.
function termsRef(node: MathNode, name: string, offset: number): MathNode {
  const r = (n: MathNode) => termsRef(n, name, offset);
  switch (node.type) {
    case 'call':
      if (node.name === name) {
        if (node.args.length !== 1) throw new MathError('Arguments', `${name}(…) takes one term number`, node.pos);
        const index: MathNode = { type: 'binary', op: '-', left: r(node.args[0]!), right: { type: 'num', value: offset } };
        return { type: 'index', target: { type: 'name', name: '__terms', pos: node.pos }, index, pos: node.pos };
      }
      return { ...node, args: node.args.map(r) };
    case 'neg':
    case 'postfix':
      return { ...node, arg: r(node.arg) };
    case 'binary':
      return { ...node, left: r(node.left), right: r(node.right) };
    case 'list':
      return { ...node, items: node.items.map(r) };
    case 'index':
      return { ...node, target: r(node.target), index: r(node.index) };
    default:
      return node;
  }
}

export interface SequenceTerms {
  name: string;
  ns: number[];
  /** NaN where a term is undefined. */
  values: number[];
}

/**
 * Terms of "u(n) = n^2" (explicit) or "u(n) = u(n-1) + 2; u(1) = 3" (recursive, any number of
 * starting values after semicolons, e.g. Fibonacci: "u(n) = u(n-1) + u(n-2); u(1) = 1; u(2) = 1")
 * for n in the range.
 */
export function sequenceTerms(text: string, range: SequenceRange, session: MathSession): SequenceTerms {
  const parts = splitTop(text.trim(), ';').filter((p) => p !== '');
  const head = SEQ_HEAD.exec(parts[0]!);
  if (!head) throw new MathError('Syntax', 'A sequence looks like u(n) = n^2');
  const name = head[1]!;
  const body = parts[0]!.slice(head[0].length).trim();
  if (body === '') throw new MathError('Syntax', `${name}(n) = needs a formula`);
  const starts = new Map<number, number>();
  const startRe = new RegExp(`^${name}\\(\\s*(-?\\d+)\\s*\\)\\s*=(?!=)(.+)$`);
  for (const p of parts.slice(1)) {
    const m = startRe.exec(p);
    if (!m) throw new MathError('Syntax', `Starting values look like ${name}(1) = 3`);
    const r = evaluateMath(m[2]!, { session });
    if (!r.ok) throw new MathError(r.error.kind, `${name}(${m[1]}): ${r.error.message}`);
    starts.set(Number(m[1]), toReal(r.value, `${name}(${m[1]})`));
  }
  const node = parse(body);
  const recursive = (function uses(n: MathNode): boolean {
    switch (n.type) {
      case 'call':
        return n.name === name || n.args.some(uses);
      case 'neg':
      case 'postfix':
        return uses(n.arg);
      case 'binary':
        return uses(n.left) || uses(n.right);
      case 'list':
        return n.items.some(uses);
      case 'index':
        return uses(n.target) || uses(n.index);
      default:
        return false;
    }
  })(node);
  if (recursive && starts.size === 0) throw new MathError('Arguments', `A recursive sequence needs a starting value, e.g. ${name}(1) = 1`);
  const first = recursive ? Math.min(...starts.keys(), range.nMin) : range.nMin;
  if (range.nMax - first + 1 > SEQUENCE_MAX_TERMS) throw new MathError('Arguments', `At most ${SEQUENCE_MAX_TERMS} terms`);
  const f = recursive ? termsRef(node, name, first - 1) : node;
  const all: number[] = [];
  const ns: number[] = [];
  const values: number[] = [];
  for (let n = first; n <= range.nMax; n++) {
    let v: number;
    const given = starts.get(n);
    if (given !== undefined) v = given;
    else {
      try {
        const r = evaluateNodeIn(f, session, { n, __terms: { kind: 'list', items: all.slice() } });
        v = typeof r === 'number' ? r : NaN;
      } catch (e) {
        if (!(e instanceof MathError)) throw e;
        if (n === range.nMin && e.kind !== 'Domain') throw e; // a typo shows on the entry
        v = NaN;
      }
    }
    all.push(v);
    if (n >= range.nMin) {
      ns.push(n);
      values.push(v);
    }
  }
  return { name, ns, values };
}

// --- derivative and tangent (M-40 part 2, AC-253) ---

export interface Tangent {
  x: number;
  y: number;
  slope: number;
  /** The tangent line across the window: x0, y0, x1, y1. */
  line: PlotSegment;
}

/** The tangent to f at x0 across the window, or null where f or its slope is undefined. */
export function tangentLine(f: CompiledFn, x0: number, win: PlotWindow): Tangent | null {
  const y = f(x0);
  if (!Number.isFinite(x0) || !Number.isFinite(y)) return null;
  const slope = slopeAt(f, x0);
  if (!Number.isFinite(slope)) return null;
  const at = (x: number) => y + slope * (x - x0);
  return { x: x0, y, slope, line: [win.xMin, at(win.xMin), win.xMax, at(win.xMax)] };
}

/** f′ as a function, by central differences (slopeAt). */
export function derivativeOf(f: CompiledFn): CompiledFn {
  return (x) => (Number.isFinite(f(x)) ? slopeAt(f, x) : NaN);
}
