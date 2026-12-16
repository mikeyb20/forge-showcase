// packages/forge-sdk/src/math/ode.ts
// Differential equations (M-41, F-39): adaptive Runge–Kutta 4(5) by Dormand and Prince, the
// method of MATLAB's ode45 and SciPy's RK45, for y' = f(t, y) with y a vector; plus the
// pieces the graph needs (a slope field and solution curves). Pure numbers: the evaluator and
// the graph build f from typed text.

import { MathError } from './errors';
import type { PlotSegment, PlotWindow } from './plot';

export type OdeRhs = (t: number, y: readonly number[]) => number[];

export interface OdeOptions {
  /** Relative tolerance per step. Default 1e-10. */
  rtol?: number;
  /** Absolute tolerance per step. Default 1e-12. */
  atol?: number;
  /** Most accepted plus rejected steps. Default 50 000 (about half a second of typed f). */
  maxSteps?: number;
  /** Largest step. Default the whole span. */
  maxStep?: number;
  /** Stop (without an error) when this returns true for an accepted point. */
  stop?: (t: number, y: readonly number[]) => boolean;
  /** On an error, return the points so far (ended: 'error') instead of throwing. */
  partial?: boolean;
}

export interface OdeSolution {
  t: number[];
  y: number[][];
  /** Why it ended early: 'stopped' by opts.stop, or 'error' (with opts.partial). */
  ended?: 'stopped' | 'error';
  message?: string;
}

// Dormand–Prince 5(4) tableau.
const C = [0, 1 / 5, 3 / 10, 4 / 5, 8 / 9, 1, 1];
const A: number[][] = [
  [],
  [1 / 5],
  [3 / 40, 9 / 40],
  [44 / 45, -56 / 15, 32 / 9],
  [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
  [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
  [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84],
];
// 5th-order weights are A[6]; error = 5th − 4th.
const E = [71 / 57600, 0, -71 / 16695, 71 / 1920, -17253 / 339200, 22 / 525, -1 / 40];

function check(v: number[], t: number): number[] {
  for (const x of v) {
    if (!Number.isFinite(x)) throw new MathError('Domain', `The solution blows up or is undefined near x = ${formatT(t)}`);
  }
  return v;
}

const formatT = (t: number) => String(Number(t.toPrecision(6)));

/**
 * Integrate from t0 to t1 (either direction). Every accepted step is returned. Errors: the
 * right side is undefined or infinite (blow-up), the step size underflows (the problem is
 * stiff or singular), or the step budget runs out.
 */
export function rk45(f: OdeRhs, t0: number, y0: readonly number[], t1: number, opts: OdeOptions = {}): OdeSolution {
  const ts: number[] = [];
  const ys: number[][] = [];
  try {
    return rk45Into(f, t0, y0, t1, opts, ts, ys);
  } catch (e) {
    if (!opts.partial || !(e instanceof MathError) || ts.length === 0) throw e;
    return { t: ts, y: ys, ended: 'error', message: e.message };
  }
}

function rk45Into(f: OdeRhs, t0: number, y0: readonly number[], t1: number, opts: OdeOptions, ts: number[], ys: number[][]): OdeSolution {
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) throw new MathError('Arguments', 'The start and end must be numbers');
  if (y0.length === 0 || !y0.every(Number.isFinite)) throw new MathError('Arguments', 'The starting values must be numbers');
  const rtol = opts.rtol ?? 1e-10;
  const atol = opts.atol ?? 1e-12;
  const maxSteps = opts.maxSteps ?? 50_000;
  const dir = t1 >= t0 ? 1 : -1;
  const span = Math.abs(t1 - t0);
  const maxStep = Math.min(opts.maxStep ?? span, span);
  const n = y0.length;
  ts.push(t0);
  ys.push(y0.slice());
  if (span === 0) return { t: ts, y: ys };
  let t = t0;
  let y = y0.slice();
  const startSize = Math.max(...y.map(Math.abs));
  let k1 = check(f(t, y), t);
  // Starting step (Hairer, Nørsett, Wanner II.4).
  const scale = (a: number) => atol + rtol * Math.abs(a);
  const d0 = Math.sqrt(y.reduce((s, v) => s + (v / scale(v)) ** 2, 0) / n);
  const d1 = Math.sqrt(k1.reduce((s, v, i) => s + (v / scale(y[i]!)) ** 2, 0) / n);
  let h = d0 < 1e-5 || d1 < 1e-5 ? 1e-6 : (0.01 * d0) / d1;
  h = Math.min(h, maxStep, span);
  for (let step = 0; ; step++) {
    if (step >= maxSteps) throw new MathError('TooLong', `Took more than ${maxSteps} steps before x = ${formatT(t1)}; the equation may be stiff`);
    const left = Math.abs(t1 - t);
    if (h >= left) h = left;
    const minH = 16 * Number.EPSILON * Math.max(1, Math.abs(t));
    if (h < minH) {
      const size = Math.max(...y.map(Math.abs));
      if (size > 1e6 * (1 + startSize)) throw new MathError('Domain', `The solution blows up near x = ${formatT(t)}`);
      throw new MathError('Domain', `The step size became too small near x = ${formatT(t)}; the equation may be stiff or singular there`);
    }
    const k: number[][] = [k1];
    for (let s = 1; s < 7; s++) {
      const yi = y.map((v, i) => {
        let acc = v;
        for (let j = 0; j < s; j++) acc += dir * h * A[s]![j]! * k[j]![i]!;
        return acc;
      });
      const ks = f(t + dir * h * C[s]!, yi);
      if (!ks.every(Number.isFinite)) {
        k.length = 0;
        break;
      }
      k.push(ks);
    }
    if (k.length < 7) {
      // Undefined inside the step: try a smaller one.
      h /= 4;
      continue;
    }
    const yNew = y.map((v, i) => {
      let acc = v;
      for (let j = 0; j < 6; j++) acc += dir * h * A[6]![j]! * k[j]![i]!;
      return acc;
    });
    let err = 0;
    for (let i = 0; i < n; i++) {
      let e = 0;
      for (let j = 0; j < 7; j++) e += E[j]! * k[j]![i]!;
      e *= h;
      const sc = atol + rtol * Math.max(Math.abs(y[i]!), Math.abs(yNew[i]!));
      err += (e / sc) ** 2;
    }
    err = Math.sqrt(err / n);
    if (!Number.isFinite(err)) {
      h /= 4;
      continue;
    }
    if (err <= 1) {
      t = left === h ? t1 : t + dir * h;
      y = check(yNew, t);
      k1 = k[6]!; // FSAL: the last stage is f at the new point
      ts.push(t);
      ys.push(y);
      if (opts.stop?.(t, y)) return { t: ts, y: ys, ended: 'stopped' };
      if (t === t1) return { t: ts, y: ys };
      const fac = err === 0 ? 5 : Math.min(5, Math.max(0.2, 0.9 * err ** -0.2));
      h = Math.min(h * fac, maxStep);
    } else {
      h *= Math.max(0.2, 0.9 * err ** -0.2);
    }
  }
}

/** y at t1. */
export function odeAt(f: OdeRhs, t0: number, y0: readonly number[], t1: number, opts: OdeOptions = {}): number[] {
  const s = rk45(f, t0, y0, t1, opts);
  return s.y[s.y.length - 1]!;
}

/** Values at `rows` + 1 evenly spaced points from t0 to t1, each reached by integrating on. */
export function odeTable(f: OdeRhs, t0: number, y0: readonly number[], t1: number, rows: number, opts: OdeOptions = {}): { t: number[]; y: number[][] } {
  if (!Number.isInteger(rows) || rows < 1 || rows > 1000) throw new MathError('Arguments', 'Rows must be a whole number from 1 to 1000');
  const t = [t0];
  const y = [y0.slice()];
  let cur = y0.slice();
  for (let k = 1; k <= rows; k++) {
    const a = t0 + ((t1 - t0) * (k - 1)) / rows;
    const b = t0 + ((t1 - t0) * k) / rows;
    cur = odeAt(f, a, cur, b, opts);
    t.push(b);
    y.push(cur);
  }
  return { t, y };
}

// --- graph pieces ---

/**
 * A slope field for y' = F(x, y): one short segment per grid point, the same length on screen
 * whatever the slope. `aspect` is the drawing's height over width in pixels.
 */
export function slopeField(F: (x: number, y: number) => number, win: PlotWindow, opts: { nx?: number; ny?: number; aspect?: number } = {}): PlotSegment[] {
  const nx = opts.nx ?? 21;
  const aspect = opts.aspect ?? 0.6;
  const ny = opts.ny ?? Math.max(5, Math.round(nx * aspect));
  const sx = (win.xMax - win.xMin) / nx;
  const sy = (win.yMax - win.yMin) / ny;
  // Pixels per unit, up to a common factor: width 1 across x, aspect across y.
  const px = 1 / (win.xMax - win.xMin);
  const py = aspect / (win.yMax - win.yMin);
  const half = 0.35 * Math.min(sx * px, sy * py); // in the common pixel unit
  const out: PlotSegment[] = [];
  for (let i = 0; i < nx; i++) {
    const x = win.xMin + (i + 0.5) * sx;
    for (let j = 0; j < ny; j++) {
      const y = win.yMin + (j + 0.5) * sy;
      const m = F(x, y);
      if (Number.isNaN(m)) continue;
      // Direction (1, m) in units; on screen (px, m·py); normalise there.
      let dx: number;
      let dy: number;
      if (!Number.isFinite(m)) {
        dx = 0;
        dy = half / py;
      } else {
        const len = Math.hypot(px, m * py);
        dx = half / len;
        dy = (m * half) / len;
      }
      out.push([x - dx, y - dy, x + dx, y + dy]);
    }
  }
  return out;
}

/**
 * The solution of y' = F(x, y) through (x0, y0) across the window's x range, both ways, ending
 * cleanly where it leaves the view far behind, blows up or cannot go on.
 */
export function solutionCurve(F: (x: number, y: number) => number, x0: number, y0: number, win: PlotWindow): PlotSegment {
  const f: OdeRhs = (t, y) => [F(t, y[0]!)];
  const h = win.yMax - win.yMin;
  const opts: OdeOptions = {
    rtol: 1e-8,
    atol: 1e-10,
    maxSteps: 20_000,
    maxStep: (win.xMax - win.xMin) / 200,
    stop: (_t, y) => y[0]! > win.yMax + 4 * h || y[0]! < win.yMin - 4 * h,
    partial: true,
  };
  const leg = (t1: number): { t: number[]; y: number[] } => {
    if ((t1 - x0) * (t1 > x0 ? 1 : -1) <= 0) return { t: [x0], y: [y0] };
    const s = rk45(f, x0, [y0], t1, opts);
    return { t: s.t, y: s.y.map((v) => v[0]!) };
  };
  const back = leg(win.xMin);
  const fwd = leg(win.xMax);
  const seg: number[] = [];
  for (let k = back.t.length - 1; k >= 1; k--) seg.push(back.t[k]!, back.y[k]!);
  for (let k = 0; k < fwd.t.length; k++) seg.push(fwd.t[k]!, fwd.y[k]!);
  return seg;
}

