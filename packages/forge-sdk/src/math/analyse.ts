// packages/forge-sdk/src/math/analyse.ts
// Graph analysis inside a window (AC-97): zeros, minima, maxima, intersections, the value at
// x, the slope at x and the area between two x values. Each tool scans a grid to bracket
// candidates, then refines: Brent's method (bisection safeguarded by secant and inverse
// quadratic steps) for zeros, golden-section search for extrema, central differences with
// Richardson extrapolation for slopes, adaptive Simpson for areas. Budget (NF-14): < 100 ms.

import type { CompiledFn } from './compile';

export interface GraphPoint {
  x: number;
  y: number;
}

const EPS = Number.EPSILON;
const SCAN = 400;

/**
 * Brent's method for a root of f in [a, b] where f(a) and f(b) differ in sign.
 * Returns NaN if the bracket is not a sign change.
 */
export function brentRoot(f: CompiledFn, a: number, b: number, tol = 1e-14, maxIter = 100): number {
  let fa = f(a);
  let fb = f(b);
  if (fa === 0) return a;
  if (fb === 0) return b;
  if (!(fa * fb < 0)) return NaN;
  let c = a;
  let fc = fa;
  let d = b - a;
  let e = d;
  for (let i = 0; i < maxIter; i++) {
    if (fb * fc > 0) {
      c = a;
      fc = fa;
      d = b - a;
      e = d;
    }
    if (Math.abs(fc) < Math.abs(fb)) {
      a = b;
      b = c;
      c = a;
      fa = fb;
      fb = fc;
      fc = fa;
    }
    const tol1 = 2 * EPS * Math.abs(b) + 0.5 * tol;
    const m = 0.5 * (c - b);
    if (Math.abs(m) <= tol1 || fb === 0) return b;
    if (Math.abs(e) >= tol1 && Math.abs(fa) > Math.abs(fb)) {
      // Secant or inverse quadratic interpolation.
      const s = fb / fa;
      let p: number;
      let q: number;
      if (a === c) {
        p = 2 * m * s;
        q = 1 - s;
      } else {
        const qa = fa / fc;
        const r = fb / fc;
        p = s * (2 * m * qa * (qa - r) - (b - a) * (r - 1));
        q = (qa - 1) * (r - 1) * (s - 1);
      }
      if (p > 0) q = -q;
      else p = -p;
      if (2 * p < Math.min(3 * m * q - Math.abs(tol1 * q), Math.abs(e * q))) {
        e = d;
        d = p / q;
      } else {
        d = m; // fall back to bisection
        e = d;
      }
    } else {
      d = m; // bisection
      e = d;
    }
    a = b;
    fa = fb;
    b += Math.abs(d) > tol1 ? d : m > 0 ? tol1 : -tol1;
    fb = f(b);
  }
  return b;
}

/** Plain bisection, for callers that need a guaranteed bracket shrink. */
export function bisectRoot(f: CompiledFn, a: number, b: number, iterations = 200): number {
  let fa = f(a);
  if (fa === 0) return a;
  if (!(fa * f(b) < 0)) return NaN;
  for (let i = 0; i < iterations; i++) {
    const m = (a + b) / 2;
    if (m === a || m === b) return m;
    const fm = f(m);
    if (fm === 0) return m;
    if (fa * fm < 0) b = m;
    else {
      a = m;
      fa = fm;
    }
  }
  return (a + b) / 2;
}

function dedupe(points: GraphPoint[], minGap: number): GraphPoint[] {
  const out: GraphPoint[] = [];
  for (const p of points.sort((u, v) => u.x - v.x)) {
    const last = out[out.length - 1];
    if (!last || Math.abs(p.x - last.x) > minGap) out.push(p);
  }
  return out;
}

/** Zeros of f in [a, b]: sign changes refined by Brent, poles rejected (1/x has no zero). */
export function findZeros(f: CompiledFn, a: number, b: number, scan = SCAN): GraphPoint[] {
  const out: GraphPoint[] = [];
  const dx = (b - a) / scan;
  let x0 = a;
  let y0 = f(x0);
  // Scale for "is this really ~0": the typical size of f across the window (its largest value)
  let scale = 0;
  for (let i = 0; i <= scan; i++) {
    const y = f(a + i * dx);
    if (Number.isFinite(y)) scale = Math.max(scale, Math.abs(y));
  }
  const tiny = Math.max(1e-9 * scale, 1e-12);
  if (Number.isFinite(y0) && Math.abs(y0) <= tiny) out.push({ x: x0, y: 0 });
  for (let i = 1; i <= scan; i++) {
    const x1 = i === scan ? b : a + i * dx;
    const y1 = f(x1);
    if (Number.isFinite(y0) && Number.isFinite(y1)) {
      if (Math.abs(y1) <= tiny) out.push({ x: x1, y: 0 });
      else if (y0 * y1 < 0 && Math.abs(y0) > tiny) {
        const r = brentRoot(f, x0, x1);
        const fr = f(r);
        if (Number.isFinite(fr) && Math.abs(fr) <= Math.max(1e-6 * scale, 1e-9)) out.push({ x: r, y: 0 });
      }
    }
    x0 = x1;
    y0 = y1;
  }
  // Zeros that touch without crossing (x^2 at 0): local minima of |f| that reach ~0.
  for (const p of findExtrema((x) => Math.abs(f(x)), a, b, 'min', scan)) {
    const known = out.some((q) => Math.abs(q.x - p.x) <= dx);
    if (!known && p.y <= Math.max(1e-10 * scale, 1e-12)) out.push({ x: p.x, y: 0 });
  }
  return dedupe(out, dx / 2);
}

/** Golden-section search for a minimum of f in [a, b]. */
export function goldenMin(f: CompiledFn, a: number, b: number, tol = 1e-12, maxIter = 200): GraphPoint {
  const g = (Math.sqrt(5) - 1) / 2;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = f(c);
  let fd = f(d);
  for (let i = 0; i < maxIter && Math.abs(b - a) > tol * (1 + Math.abs(a) + Math.abs(b)); i++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - g * (b - a);
      fc = f(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + g * (b - a);
      fd = f(d);
    }
  }
  const x = (a + b) / 2;
  return { x, y: f(x) };
}

/** Local minima (or maxima) of f strictly inside [a, b]. */
export function findExtrema(f: CompiledFn, a: number, b: number, kind: 'min' | 'max', scan = SCAN): GraphPoint[] {
  const s = kind === 'min' ? 1 : -1;
  const g: CompiledFn = (x) => s * f(x);
  const dx = (b - a) / scan;
  const ys: number[] = [];
  for (let i = 0; i <= scan; i++) ys.push(g(a + i * dx));
  const out: GraphPoint[] = [];
  for (let i = 1; i < scan; i++) {
    const yl = ys[i - 1]!;
    const ym = ys[i]!;
    const yr = ys[i + 1]!;
    if (!Number.isFinite(yl) || !Number.isFinite(ym) || !Number.isFinite(yr)) continue;
    if (ym <= yl && ym < yr) {
      const p = goldenMin(g, a + (i - 1) * dx, a + (i + 1) * dx);
      if (Number.isFinite(p.y)) out.push({ x: p.x, y: s * p.y });
    }
  }
  return dedupe(out, dx / 2);
}

/** Points where f and g meet in [a, b] (AC-97 intersect). */
export function findIntersections(f: CompiledFn, g: CompiledFn, a: number, b: number): GraphPoint[] {
  return findZeros((x) => f(x) - g(x), a, b).map((p) => ({ x: p.x, y: f(p.x) }));
}

/** Slope at x: central difference with one Richardson step (error O(h^4)). */
export function slopeAt(f: CompiledFn, x: number): number {
  const h = Math.cbrt(EPS) * Math.max(1, Math.abs(x)) * 4;
  const d = (hh: number) => (f(x + hh) - f(x - hh)) / (2 * hh);
  return (4 * d(h / 2) - d(h)) / 3;
}

/** Area under f from a to b (signed) by adaptive Simpson; NaN if f is not finite there. */
export function areaUnder(f: CompiledFn, a: number, b: number, tol = 1e-10, maxDepth = 40): number {
  if (a === b) return 0;
  if (a > b) return -areaUnder(f, b, a, tol, maxDepth);
  let bad = false;
  const F = (x: number) => {
    const y = f(x);
    if (!Number.isFinite(y)) bad = true;
    return y;
  };
  let budget = 200000; // evaluation cap keeps a nasty integrand inside the NF-14 budget
  const simpson = (l: number, r: number, fl: number, fm: number, fr: number) => ((r - l) / 6) * (fl + 4 * fm + fr);
  const rec = (l: number, r: number, fl: number, fm: number, fr: number, whole: number, eps: number, depth: number): number => {
    const m = (l + r) / 2;
    const lm = (l + m) / 2;
    const rm = (m + r) / 2;
    const flm = F(lm);
    const frm = F(rm);
    budget -= 2;
    const left = simpson(l, m, fl, flm, fm);
    const right = simpson(m, r, fm, frm, fr);
    const diff = left + right - whole;
    if (bad || depth <= 0 || budget <= 0 || Math.abs(diff) <= 15 * eps) return left + right + diff / 15;
    return rec(l, m, fl, flm, fm, left, eps / 2, depth - 1) + rec(m, r, fm, frm, fr, right, eps / 2, depth - 1);
  };
  // Split into a few panels first so a narrow feature is not missed by the first estimate.
  const panels = 16;
  let total = 0;
  for (let k = 0; k < panels; k++) {
    const l = a + ((b - a) * k) / panels;
    const r = k === panels - 1 ? b : a + ((b - a) * (k + 1)) / panels;
    const fl = F(l);
    const fm = F((l + r) / 2);
    const fr = F(r);
    total += rec(l, r, fl, fm, fr, simpson(l, r, fl, fm, fr), tol / panels, maxDepth);
  }
  return bad ? NaN : total;
}
