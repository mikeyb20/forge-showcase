// packages/forge-sdk/src/math/solve.ts
// Solver (AC-103): numeric f(x) = 0 from a guess or across a range, and every root of a
// polynomial up to degree 6, complex ones included.
//
// From a guess: Newton steps with a numeric slope; if they wander off or stall, search
// outwards from the guess for a sign change and finish with Brent. Across a range: the same
// sign-change scan the graph uses (analyse.ts findZeros), so the two always agree.
// Polynomials: Durand-Kerner (all roots at once, no deflation error), then two Newton steps
// per root on the original polynomial. Exact zero roots are factored out first.

import { brentRoot, findZeros, slopeAt } from './analyse';
import type { CompiledFn } from './compile';
import { MathError } from './errors';
import { complex, type MathScalar } from './values';

export const POLY_MAX_DEGREE = 6;

/** Every x in [lo, hi] with f(x) = 0, left to right. */
export function solveInRange(f: CompiledFn, lo: number, hi: number): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi) {
    throw new MathError('Arguments', 'The range needs a low value below the high value');
  }
  return findZeros(f, lo, hi).map((p) => p.x);
}

function small(f: CompiledFn, x: number): boolean {
  const y = f(x);
  return Number.isFinite(y) && Math.abs(y) <= 1e-10 * Math.max(1, Math.abs(x));
}

/** One x near `guess` with f(x) = 0; a Domain error when none is found. */
export function solveFromGuess(f: CompiledFn, guess: number): number {
  if (!Number.isFinite(guess)) throw new MathError('Arguments', 'The guess must be a number');
  // Newton.
  let x = guess;
  for (let i = 0; i < 60; i++) {
    const y = f(x);
    if (!Number.isFinite(y)) break;
    if (y === 0) return x;
    const d = slopeAt(f, x);
    if (!Number.isFinite(d) || d === 0) break;
    const step = y / d;
    const next = x - step;
    if (!Number.isFinite(next)) break;
    if (Math.abs(step) <= 1e-15 * Math.max(1, Math.abs(next))) {
      if (small(f, next)) return next;
      break;
    }
    x = next;
  }
  if (small(f, x)) return x;
  // Bracket search: widen a window around the guess until the sign changes.
  const y0 = f(guess);
  let h = 0.01 * Math.max(1, Math.abs(guess));
  let left = guess;
  let right = guess;
  let yl = y0;
  let yr = y0;
  for (let i = 0; i < 80; i++) {
    const nl = guess - h;
    const nr = guess + h;
    const fl = f(nl);
    const fr = f(nr);
    if (Number.isFinite(fr) && Number.isFinite(yr) && fr * yr <= 0) {
      const r = brentRoot(f, right, nr);
      if (small(f, r)) return r;
    }
    if (Number.isFinite(fl) && Number.isFinite(yl) && fl * yl <= 0) {
      const r = brentRoot(f, nl, left);
      if (small(f, r)) return r;
    }
    left = nl;
    right = nr;
    yl = fl;
    yr = fr;
    h *= 1.6;
    if (h > 1e12) break;
  }
  throw new MathError('Domain', 'No solution found near that guess');
}

// --- polynomials ---

type C = [number, number];
const cmul = ([a, b]: C, [c, d]: C): C => [a * c - b * d, a * d + b * c];
const csub = ([a, b]: C, [c, d]: C): C => [a - c, b - d];
function cdiv([a, b]: C, [c, d]: C): C {
  const den = c * c + d * d;
  return [(a * c + b * d) / den, (b * c - a * d) / den];
}

/** p(z) and p'(z) by Horner; coefficients highest power first. */
function horner(coef: readonly number[], z: C): { p: C; dp: C } {
  let p: C = [coef[0]!, 0];
  let dp: C = [0, 0];
  for (let k = 1; k < coef.length; k++) {
    const dz = cmul(dp, z);
    dp = [dz[0] + p[0], dz[1] + p[1]];
    const pz = cmul(p, z);
    p = [pz[0] + coef[k]!, pz[1]];
  }
  return { p, dp };
}

function durandKerner(monic: readonly number[]): C[] {
  const n = monic.length - 1;
  const radius = 1 + Math.max(...monic.slice(1).map(Math.abs));
  // Starting points on a circle, not symmetric about the real axis (that would stall).
  let z: C[] = Array.from({ length: n }, (_, k) => {
    const t = (2 * Math.PI * k) / n + 0.4;
    return [radius * Math.cos(t), radius * Math.sin(t)];
  });
  for (let it = 0; it < 2000; it++) {
    let moved = 0;
    const next = z.map((zi, i) => {
      let den: C = [1, 0];
      z.forEach((zj, j) => {
        if (j !== i) den = cmul(den, csub(zi, zj));
      });
      const delta = cdiv(horner(monic, zi).p, den);
      moved = Math.max(moved, Math.hypot(delta[0], delta[1]));
      return csub(zi, delta);
    });
    z = next;
    if (moved <= 1e-15 * radius) break;
  }
  return z;
}

/**
 * All roots of a polynomial given its coefficients, highest power first: [1, 0, -1] is x² − 1.
 * Real roots come back as numbers, complex ones as Complex, sorted by real then imaginary part.
 */
export function polyRoots(coefficients: readonly number[]): MathScalar[] {
  if (!coefficients.every(Number.isFinite)) throw new MathError('Domain', 'Every coefficient must be a number');
  let coef = [...coefficients];
  while (coef.length > 0 && coef[0] === 0) coef.shift();
  const degree = coef.length - 1;
  if (degree < 1) throw new MathError('Arguments', 'The polynomial needs degree 1 or more');
  if (degree > POLY_MAX_DEGREE) throw new MathError('Arguments', `Degree ${POLY_MAX_DEGREE} is the most`);
  const roots: C[] = [];
  while (coef.length > 1 && coef[coef.length - 1] === 0) {
    coef.pop();
    roots.push([0, 0]);
  }
  if (coef.length > 1) {
    const lead = coef[0]!;
    const monic = coef.map((c) => c / lead);
    for (let z of durandKerner(monic)) {
      for (let k = 0; k < 2; k++) {
        const { p, dp } = horner(monic, z);
        if (dp[0] === 0 && dp[1] === 0) break;
        const step = cdiv(p, dp);
        const nz = csub(z, step);
        // Keep the step only if it makes |p| smaller (near a repeated root it may not).
        const before = Math.hypot(p[0], p[1]);
        const after = horner(monic, nz).p;
        if (Math.hypot(after[0], after[1]) < before) z = nz;
      }
      roots.push(z);
    }
  }
  // Real coefficients: imaginary parts this small are rounding, not a complex pair.
  const scale = Math.max(1, ...roots.map(([a, b]) => Math.hypot(a, b)));
  const values = roots.map(([re, im]) => {
    const r = Math.abs(re) <= 1e-14 * scale ? 0 : re;
    return Math.abs(im) <= 1e-9 * scale ? r : complex(r, im);
  });
  return values.sort((u, v) => {
    const [ur, ui] = typeof u === 'number' ? [u, 0] : [u.re, u.im];
    const [vr, vi] = typeof v === 'number' ? [v, 0] : [v.re, v.im];
    return ur - vr || ui - vi;
  });
}
