// packages/forge-sdk/src/math/graphState.ts
// Graph mode state shared by web (M-29) and phone (M-31): up to 6 curves, the graph kind
// (function, parametric, polar), the window and the parameter range; compiling it against
// the scientific session (so user variables and functions can be graphed) and storing it.

import type { MathErrorInfo } from './errors';
import { compileFunction, type CompiledFn } from './compile';
import { createMathSession, evaluateMath, type MathSession } from './evaluate';
import {
  DEFAULT_PLOT_WINDOW,
  isValidWindow,
  sampleFunction,
  sampleParametric,
  samplePolar,
  type PlotSegment,
  type PlotWindow,
} from './plot';
import { slopeField, solutionCurve } from './ode';
import { GRAPH3D_VARIABLES, entry3DParts, parseGraph3D, type Graph3DState } from './graph3d';
import { GRAPH4D_VARIABLES, entry4DParts, parseGraph4D, type Graph4DState } from './graph4d';
import { MAX_BINS, type Bin, type BoxPlot } from './stats2';
import {
  GRAPH_MAX_SLIDERS,
  compileEntry,
  defaultSlider,
  freeNames,
  implicitSegments,
  inequalityFill,
  isStrict,
  validSlider,
  type EntryShape,
  type Fill,
  type GraphSlider,
  DEFAULT_SEQUENCE_RANGE,
  derivativeOf,
  tangentLine,
  validSequenceRange,
  type SequenceRange,
  type SequenceTerms,
  type Tangent,
} from './graph2';
import { toReal } from './values';
import { GRAPH_MAX_CURVES } from './limits';

export const GRAPH_STORAGE_KEY = 'forge_graph_v1';
export { GRAPH_MAX_CURVES };

/** '3d' (M-42) draws `space` and '4d' (fix list 23, 5b) draws `hyper` on the web; the 2D entries are kept meanwhile. */
export type GraphKind = 'function' | 'parametric' | 'polar' | '3d' | '4d';

export interface GraphEntry {
  /** y = f(x), r(θ), or x(t) for parametric. */
  text: string;
  /** y(t) for parametric. */
  textY: string;
  visible: boolean;
  /** Function mode: also draw f′ (M-40, AC-253). */
  derivative?: boolean;
  /** Function mode: draw the tangent at this x (an expression; sliders work). */
  tangentAt?: string;
}

export interface GraphState {
  kind: GraphKind;
  /** Always GRAPH_MAX_CURVES entries; blank text means unused. */
  entries: GraphEntry[];
  window: PlotWindow;
  /** Parameter range for parametric (t) and polar (θ). */
  tMin: number;
  tMax: number;
  /** Data points drawn as a scatter plot (AC-101, sent from the Lists tool). */
  scatter?: GraphScatter;
  /** A histogram or box plot (M-39, AC-198, sent from the Stats tool). */
  statPlot?: GraphStatPlot;
  /** Sliders for the free names in the entries (M-40, AC-231). */
  sliders?: GraphSlider[];
  /** The n range sequences are drawn over (AC-254); default 1 to 20. */
  seqRange?: SequenceRange;
  /** The 3D graph (M-42, AC-241): its own entries, ranges and view. */
  space?: Graph3DState;
  /** The 4D graph (fix list 23, 5b): its own entries, turn, projection and view; versioned. */
  hyper?: Graph4DState;
}

export type GraphStatPlot = { kind: 'histogram'; bins: Bin[] } | { kind: 'box'; box: BoxPlot };

/** Shapes in graph coordinates, so the web canvas and the phone SVG draw the same thing. */
export interface StatPlotShapes {
  rects: { x0: number; y0: number; x1: number; y1: number }[];
  lines: { x0: number; y0: number; x1: number; y1: number }[];
  points: { x: number; y: number }[];
}

export interface GraphScatter {
  xs: number[];
  ys: number[];
}

const SCATTER_MAX = 10_000;

const blank = (): GraphEntry => ({ text: '', textY: '', visible: true });

export function createGraphState(): GraphState {
  const entries = Array.from({ length: GRAPH_MAX_CURVES }, blank);
  return { kind: 'function', entries, window: { ...DEFAULT_PLOT_WINDOW }, tMin: 0, tMax: 2 * Math.PI };
}

/** The free variable each kind uses. */
export function graphVariable(kind: GraphKind): string {
  return kind === 'function' || kind === '3d' || kind === '4d' ? 'x' : kind === 'parametric' ? 't' : 'θ';
}

/** Label in front of each entry, e.g. "y1 =", "r3 =", "x2(t) =". */
export function graphEntryLabel(kind: GraphKind, index: number, part: 'x' | 'y' = 'x'): string {
  const n = index + 1;
  if (kind === 'function') return `y${n} =`;
  if (kind === 'polar') return `r${n} =`;
  if (kind === '3d') return `z${n} =`;
  if (kind === '4d') return `${n}:`;
  return part === 'x' ? `x${n}(t) =` : `y${n}(t) =`;
}

// "theta" is accepted as a spelling of θ.
function normaliseText(text: string, kind: GraphKind): string {
  const t = text.trim();
  return kind === 'polar' ? t.replace(/(^|[^A-Za-z_])theta(?![A-Za-z0-9_])/g, '$1θ') : t;
}

export interface CompiledCurve {
  index: number;
  /** Function mode (M-40): what the entry is. f is set only for y = f(x). */
  shape?: EntryShape;
  /** f(x), r(θ) or x(t). */
  f: CompiledFn | null;
  /** y(t) for parametric. */
  g: CompiledFn | null;
  error: MathErrorInfo | null;
}

/** Compile every non-blank entry against the session. Blank entries are left out. */
export function compileGraph(state: GraphState, session: MathSession = createMathSession()): CompiledCurve[] {
  const variable = graphVariable(state.kind);
  const out: CompiledCurve[] = [];
  if (state.kind === '3d' || state.kind === '4d') return out; // compiled by graph3d / graph4d
  session = graphSession(state, session);
  state.entries.forEach((e, index) => {
    const text = normaliseText(e.text, state.kind);
    const textY = normaliseText(e.textY, state.kind);
    if (text === '' && (state.kind !== 'parametric' || textY === '')) return;
    if (state.kind === 'function') {
      const r = compileEntry(text, session, state.seqRange ?? DEFAULT_SEQUENCE_RANGE);
      if (!r.ok) out.push({ index, f: null, g: null, error: r.error });
      else out.push({ index, shape: r.value, f: r.value.kind === 'function' ? r.value.f : null, g: null, error: null });
      return;
    }
    const f = compileFunction(text, { variable, session });
    if (!f.ok) {
      out.push({ index, f: null, g: null, error: f.error });
      return;
    }
    if (state.kind !== 'parametric') {
      out.push({ index, f: f.value, g: null, error: null });
      return;
    }
    const g = compileFunction(textY, { variable, session });
    out.push(g.ok ? { index, f: f.value, g: g.value, error: null } : { index, f: null, g: null, error: g.error });
  });
  return out;
}

/** Points to draw for one compiled curve in the current window */
export function sampleCurve(
  state: GraphState,
  curve: CompiledCurve,
  samples: number,
  session: MathSession = createMathSession(),
): PlotSegment[] {
  const shape = curve.shape;
  if (state.kind === 'function' && shape && shape.kind !== 'function') {
    const grid = gridFor(samples);
    if (shape.kind === 'implicit') return implicitSegments(shape.F, state.window, grid);
    if (shape.kind === 'slopefield') return shape.starts.xs.map((x0, k) => solutionCurve(shape.F, x0, shape.starts.ys[k]!, state.window));
    if (shape.kind === 'inequality') {
      return shape.yForm ? sampleFunction(shape.yForm.f, state.window, { samples }) : implicitSegments(shape.F, state.window, grid);
    }
    return [];
  }
  if (!curve.f) return [];
  if (state.kind === 'function') return sampleFunction(curve.f, state.window, { samples });
  if (state.kind === 'parametric') {
    if (!curve.g) return [];
    return sampleParametric(curve.f, curve.g, state.tMin, state.tMax, { samples: samples * 2, window: state.window });
  }
  return samplePolar(curve.f, state.tMin, state.tMax, {
    samples: samples * 2,
    window: state.window,
    deg: session.angle === 'deg',
  });
}

/** Grid for implicit curves: about one cell per 5 samples across (5 px at one sample per pixel). */
function gridFor(samples: number): { nx: number; ny: number } {
  const nx = Math.max(40, Math.min(400, Math.round(samples / 5)));
  return { nx, ny: Math.round(nx * 0.75) };
}

export interface EntryExtras {
  /** f′ as a curve, when the entry asks for it (AC-253). */
  derivative?: PlotSegment[];
  /** The tangent at the entry's tangentAt x (AC-253). */
  tangent?: Tangent;
  /** Why the tangent could not be drawn. */
  tangentError?: string;
  /** A sequence's terms, for the table (AC-254). */
  sequence?: SequenceTerms;
  /** Shading of an inequality. */
  fill?: Fill;
  /** Points of a point entry. */
  points?: { xs: number[]; ys: number[] };
  /** Short slope segments of a slope field y' = f(x, y) (AC-237), drawn thin. */
  field?: PlotSegment[];
  /** Draw the curve dashed (a strict inequality's edge). */
  dashed: boolean;
}

/** What a function-mode entry draws besides its curve: shading, points, a dashed edge. */
export function entryExtras(
  state: GraphState,
  curve: CompiledCurve,
  samples: number,
  session: MathSession = createMathSession(),
  /** The drawing's height over width, so slope marks have one length on screen. */
  aspect = 0.75,
): EntryExtras {
  const shape = curve.shape;
  if (state.kind !== 'function' || !shape) return { dashed: false };
  if (shape.kind === 'slopefield') {
    const nx = Math.max(12, Math.min(25, Math.round(samples / 25)));
    const out: EntryExtras = { field: slopeField(shape.F, state.window, { nx, aspect }), dashed: false };
    if (shape.starts.xs.length > 0) out.points = shape.starts;
    return out;
  }
  if (shape.kind === 'points') return { points: { xs: shape.xs, ys: shape.ys }, dashed: false };
  if (shape.kind === 'sequence') {
    const ok = shape.terms.values.map((v, i) => [shape.terms.ns[i]!, v] as const).filter(([, v]) => Number.isFinite(v));
    return { points: { xs: ok.map((p) => p[0]), ys: ok.map((p) => p[1]) }, sequence: shape.terms, dashed: false };
  }
  if (shape.kind === 'function') {
    const entry = state.entries[curve.index];
    const out: EntryExtras = { dashed: false };
    if (entry?.derivative) out.derivative = sampleFunction(derivativeOf(shape.f), state.window, { samples });
    const at = entry?.tangentAt?.trim();
    if (at) {
      const r = evaluateMath(at, { session: graphSession(state, session) });
      try {
        if (!r.ok) throw new Error(r.error.message);
        const t = tangentLine(shape.f, toReal(r.value, 'Tangent x'), state.window);
        if (t) out.tangent = t;
        else out.tangentError = 'No tangent there';
      } catch (e) {
        out.tangentError = e instanceof Error ? e.message : 'No tangent there';
      }
    }
    return out;
  }
  if (shape.kind === 'inequality') return { fill: inequalityFill(shape, state.window, { ...gridFor(samples), samples }), dashed: isStrict(shape) };
  return { dashed: false };
}

/** The session the entries are compiled in: the scientific session plus the slider values. */
export function graphSession(state: GraphState, session: MathSession): MathSession {
  if (!state.sliders || state.sliders.length === 0) return session;
  const vars = { ...session.vars };
  for (const s of state.sliders) if (!Object.prototype.hasOwnProperty.call(session.vars, s.name)) vars[s.name] = s.value;
  return { ...session, vars };
}

/**
 * Sliders for exactly the free names the entries use now (AC-231): new names get a default
 * slider, unused ones are dropped, existing ones keep their settings. At most 8.
 */
export function syncSliders(state: GraphState, session: MathSession): GraphState {
  const vars = state.kind === 'function' ? ['x', 'y'] : [graphVariable(state.kind)];
  const names: string[] = [];
  if (state.kind === '3d') {
    for (const e of state.space?.entries ?? []) {
      for (const t of [...entry3DParts(e.text), e.color ?? '']) for (const n of freeNames(t, GRAPH3D_VARIABLES, session)) if (!names.includes(n)) names.push(n);
    }
  }
  if (state.kind === '4d') {
    for (const e of state.hyper?.entries ?? []) {
      for (const t of entry4DParts(e.text)) for (const n of freeNames(t, GRAPH4D_VARIABLES, session)) if (!names.includes(n)) names.push(n);
    }
  }
  for (const e of state.kind === '3d' || state.kind === '4d' ? [] : state.entries) {
    for (const t of [normaliseText(e.text, state.kind), state.kind === 'parametric' ? normaliseText(e.textY, state.kind) : '', state.kind === 'function' ? (e.tangentAt ?? '') : '']) {
      for (const n of freeNames(t, vars, session)) if (!names.includes(n)) names.push(n);
    }
  }
  const old = state.sliders ?? [];
  const next = names.slice(0, GRAPH_MAX_SLIDERS).map((n) => old.find((s) => s.name === n) ?? defaultSlider(n));
  const same = next.length === old.length && next.every((s, k) => s === old[k]);
  if (same) return state;
  if (next.length === 0) {
    const { sliders: _drop, ...rest } = state;
    return rest;
  }
  return { ...state, sliders: next };
}

/** Change one slider; the value is kept inside min..max, and bad settings are ignored. */
export function setSlider(state: GraphState, name: string, patch: Partial<Omit<GraphSlider, 'name'>>): GraphState {
  const sliders = (state.sliders ?? []).map((s) => (s.name === name ? (validSlider({ ...s, ...patch }) ?? s) : s));
  return { ...state, sliders };
}

/** Set the n range of sequences; an unusable range is ignored. */
export function setSequenceRange(state: GraphState, nMin: number, nMax: number): GraphState {
  const r = validSequenceRange({ nMin, nMax });
  return r ? { ...state, seqRange: r } : state;
}

/** Default parameter range for a kind: 0 to 2π (or 0 to 360 in degrees). */
export function defaultParamRange(session: MathSession): { tMin: number; tMax: number } {
  return { tMin: 0, tMax: session.angle === 'deg' ? 360 : 2 * Math.PI };
}

/**
 * Put a regression curve and its data on the graph (AC-101): function mode, the curve in the
 * first blank entry (or the last entry when all six are used), the points as a scatter plot,
 * and a window that fits the points with a 10% margin.
 */
export function sendFitToGraph(state: GraphState, expression: string, xs: readonly number[], ys: readonly number[]): GraphState {
  const n = Math.min(xs.length, ys.length, SCATTER_MAX);
  const px = xs.slice(0, n);
  const py = ys.slice(0, n);
  const free = state.kind === 'function' ? state.entries.findIndex((e) => e.text.trim() === '') : 0;
  const slot = free === -1 ? GRAPH_MAX_CURVES - 1 : free;
  const entries =
    state.kind === 'function' ? state.entries.map((e) => ({ ...e })) : createGraphState().entries;
  entries[slot] = { text: expression, textY: '', visible: true };
  return { ...state, kind: 'function', entries, window: fitWindow(px, py), scatter: { xs: px, ys: py } };
}

/** Put an ODE tool's slope-field entry on the graph (AC-239), with a window around its table. */
export function sendOdeToGraph(state: GraphState, entry: string, xs: readonly number[], ys: readonly number[]): GraphState {
  const free = state.kind === 'function' ? state.entries.findIndex((e) => e.text.trim() === '') : 0;
  const slot = free === -1 ? GRAPH_MAX_CURVES - 1 : free;
  const entries = state.kind === 'function' ? state.entries.map((e) => ({ ...e })) : createGraphState().entries;
  entries[slot] = { text: entry, textY: '', visible: true };
  const fx = xs.filter(Number.isFinite);
  const fy = ys.filter(Number.isFinite);
  return { ...state, kind: 'function', entries, window: fitWindow(fx, fy) };
}

/** Put a histogram or box plot on the graph in function mode, with a window that fits it. */
export function sendStatPlotToGraph(state: GraphState, plot: GraphStatPlot): GraphState {
  const base = state.kind === 'function' ? state : { ...state, kind: 'function' as const, entries: createGraphState().entries };
  return { ...base, statPlot: plot, window: statPlotWindow(plot) };
}

export function clearStatPlot(state: GraphState): GraphState {
  const { statPlot: _drop, ...rest } = state;
  return rest;
}

/** Box plots sit between these heights; the window puts them in the middle. */
const BOX_Y0 = 0.25;
const BOX_Y1 = 0.75;

function statPlotWindow(plot: GraphStatPlot): PlotWindow {
  if (plot.kind === 'histogram') {
    const lo = plot.bins[0]!.lo;
    const hi = plot.bins[plot.bins.length - 1]!.hi;
    const top = Math.max(1, ...plot.bins.map((b) => b.count));
    const pad = (hi - lo) * 0.05;
    return { xMin: lo - pad, xMax: hi + pad, yMin: -top * 0.08, yMax: top * 1.15 };
  }
  const { min, max } = plot.box;
  const pad = max > min ? (max - min) * 0.1 : 1;
  return { xMin: min - pad, xMax: max + pad, yMin: -0.5, yMax: 1.5 };
}

export function statPlotShapes(plot: GraphStatPlot): StatPlotShapes {
  if (plot.kind === 'histogram') {
    return { rects: plot.bins.filter((b) => b.count > 0).map((b) => ({ x0: b.lo, y0: 0, x1: b.hi, y1: b.count })), lines: [], points: [] };
  }
  const b = plot.box;
  const mid = (BOX_Y0 + BOX_Y1) / 2;
  const cap = (BOX_Y1 - BOX_Y0) / 4;
  return {
    rects: [{ x0: b.q1, y0: BOX_Y0, x1: b.q3, y1: BOX_Y1 }],
    lines: [
      { x0: b.median, y0: BOX_Y0, x1: b.median, y1: BOX_Y1 },
      { x0: b.lowWhisker, y0: mid, x1: b.q1, y1: mid },
      { x0: b.q3, y0: mid, x1: b.highWhisker, y1: mid },
      { x0: b.lowWhisker, y0: mid - cap, x1: b.lowWhisker, y1: mid + cap },
      { x0: b.highWhisker, y0: mid - cap, x1: b.highWhisker, y1: mid + cap },
    ],
    points: b.outliers.map((x) => ({ x, y: mid })),
  };
}

/** Remove the scatter plot. */
export function clearScatter(state: GraphState): GraphState {
  const { scatter: _drop, ...rest } = state;
  return rest;
}

function fitWindow(xs: readonly number[], ys: readonly number[]): PlotWindow {
  const span = (vs: readonly number[]): [number, number] => {
    if (vs.length === 0) return [-10, 10];
    let lo = Math.min(...vs);
    let hi = Math.max(...vs);
    if (lo === hi) {
      lo -= 1;
      hi += 1;
    }
    const pad = (hi - lo) * 0.1;
    return [lo - pad, hi + pad];
  };
  const [xMin, xMax] = span(xs);
  const [yMin, yMax] = span(ys);
  return { xMin, xMax, yMin, yMax };
}

function parseScatter(v: unknown): GraphScatter | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const ok = (a: unknown): a is number[] => Array.isArray(a) && a.length <= SCATTER_MAX && a.every((x) => typeof x === 'number' && Number.isFinite(x));
  if (!ok(o['xs']) || !ok(o['ys']) || o['xs'].length !== o['ys'].length || o['xs'].length === 0) return undefined;
  return { xs: o['xs'], ys: o['ys'] };
}

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function parseStatPlot(v: unknown): GraphStatPlot | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  if (o['kind'] === 'histogram') {
    const bins = o['bins'];
    if (!Array.isArray(bins) || bins.length === 0 || bins.length > MAX_BINS) return undefined;
    const out: Bin[] = [];
    for (const b of bins as unknown[]) {
      if (typeof b !== 'object' || b === null) return undefined;
      const r = b as Record<string, unknown>;
      if (!finite(r['lo']) || !finite(r['hi']) || !finite(r['count']) || r['hi'] <= r['lo'] || r['count'] < 0) return undefined;
      out.push({ lo: r['lo'], hi: r['hi'], count: r['count'] });
    }
    return { kind: 'histogram', bins: out };
  }
  if (o['kind'] === 'box' && typeof o['box'] === 'object' && o['box'] !== null) {
    const b = o['box'] as Record<string, unknown>;
    const keys = ['min', 'q1', 'median', 'q3', 'max', 'lowWhisker', 'highWhisker'] as const;
    if (!keys.every((k) => finite(b[k]))) return undefined;
    const outliers = b['outliers'];
    if (!Array.isArray(outliers) || outliers.length > SCATTER_MAX || !outliers.every(finite)) return undefined;
    const n = (k: (typeof keys)[number]) => b[k] as number;
    return {
      kind: 'box',
      box: { min: n('min'), q1: n('q1'), median: n('median'), q3: n('q3'), max: n('max'), lowWhisker: n('lowWhisker'), highWhisker: n('highWhisker'), outliers: outliers as number[] },
    };
  }
  return undefined;
}

// --- storage ---

export function serializeGraph(state: GraphState): string {
  return JSON.stringify({ v: 1, ...state });
}

export function parseGraph(raw: string | null | undefined): GraphState {
  const fresh = createGraphState();
  if (!raw) return fresh;
  let d: unknown;
  try {
    d = JSON.parse(raw);
  } catch {
    return fresh;
  }
  if (typeof d !== 'object' || d === null || (d as { v?: unknown }).v !== 1) return fresh;
  const o = d as Record<string, unknown>;
  const kind: GraphKind = o['kind'] === 'parametric' || o['kind'] === 'polar' || o['kind'] === '3d' || o['kind'] === '4d' ? o['kind'] : 'function';
  const entries = fresh.entries.map((b, k) => {
    const e = Array.isArray(o['entries']) ? (o['entries'][k] as Record<string, unknown> | undefined) : undefined;
    if (!e || typeof e !== 'object') return b;
    const entry: GraphEntry = {
      text: typeof e['text'] === 'string' ? e['text'].slice(0, 500) : '',
      textY: typeof e['textY'] === 'string' ? e['textY'].slice(0, 500) : '',
      visible: e['visible'] !== false,
    };
    if (e['derivative'] === true) entry.derivative = true;
    if (typeof e['tangentAt'] === 'string' && e['tangentAt'].trim() !== '') entry.tangentAt = e['tangentAt'].slice(0, 100);
    return entry;
  });
  const w = o['window'] as PlotWindow | undefined;
  const window = w && typeof w === 'object' && isValidWindow(w) ? { xMin: w.xMin, xMax: w.xMax, yMin: w.yMin, yMax: w.yMax } : fresh.window;
  const tMin = typeof o['tMin'] === 'number' && Number.isFinite(o['tMin']) ? o['tMin'] : fresh.tMin;
  const tMax = typeof o['tMax'] === 'number' && Number.isFinite(o['tMax']) && o['tMax'] > tMin ? o['tMax'] : fresh.tMax;
  const out: GraphState = { kind, entries, window, tMin, tMax };
  const scatter = parseScatter(o['scatter']);
  if (scatter) out.scatter = scatter;
  const statPlot = parseStatPlot(o['statPlot']);
  if (statPlot) out.statPlot = statPlot;
  if (o['space'] !== undefined) out.space = parseGraph3D(o['space']);
  if (o['hyper'] !== undefined) out.hyper = parseGraph4D(o['hyper']);
  const seqRange = validSequenceRange(o['seqRange']);
  if (seqRange) out.seqRange = seqRange;
  if (Array.isArray(o['sliders'])) {
    const sliders: GraphSlider[] = [];
    for (const v of (o['sliders'] as unknown[]).slice(0, GRAPH_MAX_SLIDERS)) {
      const sl = validSlider(v);
      if (sl && !sliders.some((x) => x.name === sl.name)) sliders.push(sl);
    }
    if (sliders.length > 0) out.sliders = sliders;
  }
  return out;
}
