// packages/forge-sdk/src/math/plot.ts
// Samplers that turn a compiled function into polylines for drawing (F-23). Pure: no canvas,
// no DOM, so the web canvas (M-29) and the phone SVG (M-31) draw the same points.
//
// y = f(x): uniform samples, bisected where the curve moves more than a small part of the
// window between neighbours, and split into separate segments where the value is not finite
// or still jumps by more than the window height after the last split (a pole or a jump, as in
// 1/x and tan x: AC-95, so no false vertical line is drawn).

import type { CompiledFn } from './compile';

export interface PlotWindow {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

/** One unbroken piece of a curve: x0, y0, x1, y1, … */
export type PlotSegment = number[];

export interface SampleOptions {
  /** Uniform samples across the window; default 1000 (about one per pixel or better). */
  samples?: number;
  /** Most halvings between two uniform samples. Default 8. */
  maxDepth?: number;
  /** Refine when neighbours differ by more than this fraction of the window height. Default 0.01. */
  refineFraction?: number;
}

/** The default graph window: x and y from −10 to 10. */
export const DEFAULT_PLOT_WINDOW: PlotWindow = { xMin: -10, xMax: 10, yMin: -10, yMax: 10 };

class SegmentBuilder {
  readonly segments: PlotSegment[] = [];
  private cur: number[] = [];

  point(x: number, y: number): void {
    if (Number.isFinite(y)) this.cur.push(x, y);
    else this.break();
  }

  break(): void {
    if (this.cur.length >= 4) this.segments.push(this.cur);
    else if (this.cur.length === 2) this.segments.push(this.cur); // an isolated point
    this.cur = [];
  }
}

/** Sample y = f(x) across the window's x range. */
export function sampleFunction(f: CompiledFn, win: PlotWindow, opts: SampleOptions = {}): PlotSegment[] {
  const n = Math.max(2, Math.floor(opts.samples ?? 1000));
  const maxDepth = opts.maxDepth ?? 8;
  const height = win.yMax - win.yMin;
  const refineTol = height * (opts.refineFraction ?? 0.01);
  const out = new SegmentBuilder();

  const refine = (xa: number, ya: number, xb: number, yb: number, depth: number): void => {
    const fa = Number.isFinite(ya);
    const fb = Number.isFinite(yb);
    if (!fa && !fb) return;
    if (fa && fb) {
      const dy = Math.abs(yb - ya);
      if (dy <= refineTol) return;
      // Both ends off the same side of the window: nothing visible changes in between.
      if ((ya > win.yMax && yb > win.yMax) || (ya < win.yMin && yb < win.yMin)) {
        if (depth >= maxDepth || dy <= height * 4) return;
      }
      if (depth >= maxDepth) {
        if (dy > height) out.break(); // still a big jump at the finest step: pole or jump
        return;
      }
    } else if (depth >= maxDepth) {
      return; // reached the edge of the domain (e.g. sqrt at 0) as closely as we will
    }
    const xm = (xa + xb) / 2;
    const ym = f(xm);
    refine(xa, ya, xm, ym, depth + 1);
    out.point(xm, ym);
    refine(xm, ym, xb, yb, depth + 1);
  };

  const dx = (win.xMax - win.xMin) / (n - 1);
  let x0 = win.xMin;
  let y0 = f(x0);
  out.point(x0, y0);
  for (let i = 1; i < n; i++) {
    const x1 = i === n - 1 ? win.xMax : win.xMin + i * dx;
    const y1 = f(x1);
    refine(x0, y0, x1, y1, 0);
    out.point(x1, y1);
    x0 = x1;
    y0 = y1;
  }
  out.break();
  return out.segments;
}

export interface CurveOptions {
  /** Samples across the parameter range. Default 2000. */
  samples?: number;
  /** Window used to judge a jump (a jump larger than its size breaks the curve). */
  window?: PlotWindow;
}

/** Sample a parametric curve (x(t), y(t)) for t in [tMin, tMax] (AC-99). */
export function sampleParametric(
  fx: CompiledFn,
  fy: CompiledFn,
  tMin: number,
  tMax: number,
  opts: CurveOptions = {},
): PlotSegment[] {
  const n = Math.max(2, Math.floor(opts.samples ?? 2000));
  const w = opts.window ?? DEFAULT_PLOT_WINDOW;
  // A step of several window sizes between neighbours is a break, not a line to draw.
  const maxJumpX = 4 * (w.xMax - w.xMin);
  const maxJumpY = 4 * (w.yMax - w.yMin);
  const out = new SegmentBuilder();
  let px = NaN;
  let py = NaN;
  for (let i = 0; i < n; i++) {
    const t = tMin + ((tMax - tMin) * i) / (n - 1);
    const x = fx(t);
    const y = fy(t);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      out.break();
      px = py = NaN;
      continue;
    }
    if (Number.isFinite(px) && (Math.abs(x - px) > maxJumpX || Math.abs(y - py) > maxJumpY)) out.break();
    out.point(x, y);
    px = x;
    py = y;
  }
  out.break();
  return out.segments;
}

/** Sample a polar curve r(θ) for θ in [θMin, θMax] (AC-99). `deg` when θ is in degrees. */
export function samplePolar(
  r: CompiledFn,
  thetaMin: number,
  thetaMax: number,
  opts: CurveOptions & { deg?: boolean } = {},
): PlotSegment[] {
  const k = opts.deg ? Math.PI / 180 : 1;
  return sampleParametric(
    (t) => r(t) * Math.cos(t * k),
    (t) => r(t) * Math.sin(t * k),
    thetaMin,
    thetaMax,
    opts,
  );
}

// --- window arithmetic shared by every graph view ---

/** Zoom by `factor` (< 1 zooms in) keeping the point (cx, cy) fixed on screen. */
export function zoomWindow(w: PlotWindow, factor: number, cx?: number, cy?: number): PlotWindow {
  const x = cx ?? (w.xMin + w.xMax) / 2;
  const y = cy ?? (w.yMin + w.yMax) / 2;
  return {
    xMin: x - (x - w.xMin) * factor,
    xMax: x + (w.xMax - x) * factor,
    yMin: y - (y - w.yMin) * factor,
    yMax: y + (w.yMax - y) * factor,
  };
}

/** Zoom x and y separately (pinch along one axis). */
export function zoomWindowXY(w: PlotWindow, fx: number, fy: number, cx: number, cy: number): PlotWindow {
  return {
    xMin: cx - (cx - w.xMin) * fx,
    xMax: cx + (w.xMax - cx) * fx,
    yMin: cy - (cy - w.yMin) * fy,
    yMax: cy + (w.yMax - cy) * fy,
  };
}

/** Move the window by (dx, dy) in graph units. */
export function panWindow(w: PlotWindow, dx: number, dy: number): PlotWindow {
  return { xMin: w.xMin + dx, xMax: w.xMax + dx, yMin: w.yMin + dy, yMax: w.yMax + dy };
}

/** A typed window is usable: finite, min < max, not absurdly small or large. */
export function isValidWindow(w: PlotWindow): boolean {
  const ok = (a: number, b: number) =>
    Number.isFinite(a) && Number.isFinite(b) && b > a && b - a >= 1e-12 && b - a <= 1e15;
  return ok(w.xMin, w.xMax) && ok(w.yMin, w.yMax);
}

/** Grid lines: a 1, 2 or 5 × 10^k step giving about `target` lines across [min, max]. */
export function niceTicks(min: number, max: number, target = 10): { step: number; ticks: number[] } {
  const span = max - min;
  if (!(span > 0) || !Number.isFinite(span)) return { step: 1, ticks: [] };
  const raw = span / Math.max(1, target);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10) * mag;
  const first = Math.ceil(min / step);
  const last = Math.floor(max / step);
  const ticks: number[] = [];
  for (let k = first; k <= last && ticks.length < 1000; k++) {
    const v = k * step;
    ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  }
  return { step, ticks };
}

export interface TableRow {
  x: number;
  ys: number[];
}

/** Table view (AC-98): x from `start` by `step`, with each function's value. */
export function functionTable(fns: CompiledFn[], start: number, step: number, rows = 20): TableRow[] {
  const out: TableRow[] = [];
  const count = Math.max(0, Math.min(500, Math.floor(rows)));
  for (let k = 0; k < count; k++) {
    // Multiply rather than accumulate so 0.1 steps don't drift (0.30000000000000004).
    const x = Number((start + k * step).toPrecision(12));
    out.push({ x, ys: fns.map((f) => f(x)) });
  }
  return out;
}
