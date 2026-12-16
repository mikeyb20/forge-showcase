// packages/forge-sdk/src/math/calculus.ts
// Calculus tools (AC-104): derivative at a point, definite integral, and the sum or product of
// an expression over a whole-number range. The derivative and integral reuse the graph's
// own methods (analyse.ts: Richardson central difference, adaptive Simpson) so the Tools
// panel and the graph's Analyse menu give the same answers.

import { areaUnder, slopeAt } from './analyse';
import type { CompiledFn } from './compile';
import { MathError } from './errors';
import { sum } from './stats';

/** Most terms a sum or product may have, so one line cannot freeze the page. */
export const SERIES_MAX_TERMS = 1_000_000;

function finite(v: number, what: string): number {
  if (Number.isNaN(v)) throw new MathError('Domain', `The ${what} is undefined there`);
  if (!Number.isFinite(v)) throw new MathError('Overflow', `The ${what} is too large`);
  return v;
}

/** f′(x). */
export function derivativeAt(f: CompiledFn, x: number): number {
  if (!Number.isFinite(x)) throw new MathError('Arguments', 'The point must be a number');
  if (!Number.isFinite(f(x))) throw new MathError('Domain', 'The function is undefined at that point');
  return finite(slopeAt(f, x), 'derivative');
}

/** ∫ f from a to b. */
export function integrate(f: CompiledFn, a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) throw new MathError('Arguments', 'The limits must be numbers');
  return finite(areaUnder(f, a, b), 'integral');
}

function range(from: number, to: number): number {
  if (!Number.isInteger(from) || !Number.isInteger(to)) throw new MathError('Arguments', 'The range must be whole numbers');
  if (to < from) return 0;
  const n = to - from + 1;
  if (n > SERIES_MAX_TERMS) throw new MathError('Arguments', 'More than 1000000 terms');
  return n;
}

/** Σ f(k) for k = from … to (0 when to < from). */
export function sumRange(f: CompiledFn, from: number, to: number): number {
  const n = range(from, to);
  const terms = new Array<number>(n);
  for (let i = 0; i < n; i++) terms[i] = f(from + i);
  return finite(sum(terms), 'sum');
}

/** Π f(k) for k = from … to (1 when to < from). */
export function productRange(f: CompiledFn, from: number, to: number): number {
  const n = range(from, to);
  let p = 1;
  for (let i = 0; i < n; i++) {
    p *= f(from + i);
    if (!Number.isFinite(p) || p === 0) break;
  }
  return finite(p, 'product');
}
