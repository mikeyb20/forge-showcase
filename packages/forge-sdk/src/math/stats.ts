// packages/forge-sdk/src/math/stats.ts
// Lists and statistics (AC-101): one-variable and two-variable summaries. Quartiles use the
// method of handheld graphing calculators: Q1 and Q3 are the medians of the lower and upper
// halves, leaving out the middle value when n is odd. sx is the sample standard deviation
// (n − 1), σx the population one (n). Sums use Neumaier compensation.

import { MathError } from './errors';
import { evaluateMath, type MathSession } from './evaluate';
import { toReal } from './values';

export const LIST_MAX = 10_000;

/** Compensated sum, so 0.1 added ten thousand times is still 1000. */
export function sum(xs: readonly number[]): number {
  let s = 0;
  let c = 0;
  for (const x of xs) {
    const t = s + x;
    c += Math.abs(s) >= Math.abs(x) ? s - t + x : x - t + s;
    s = t;
  }
  return s + c;
}

export function mean(xs: readonly number[]): number {
  return sum(xs) / xs.length;
}

function medianSorted(s: readonly number[]): number {
  const n = s.length;
  const h = Math.floor(n / 2);
  return n % 2 === 1 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
}

export function median(xs: readonly number[]): number {
  return medianSorted([...xs].sort((a, b) => a - b));
}

export interface OneVarStats {
  n: number;
  mean: number;
  sum: number;
  sumSq: number;
  /** Sample standard deviation (divides by n − 1); NaN when n = 1. */
  sx: number;
  /** Population standard deviation (divides by n). */
  sigmaX: number;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
}

function checkList(xs: readonly number[], name: string): void {
  if (xs.length === 0) throw new MathError('Arguments', `${name} is empty`);
  if (xs.length > LIST_MAX) throw new MathError('Arguments', `${name} has more than ${LIST_MAX} values`);
  if (!xs.every(Number.isFinite)) throw new MathError('Domain', `${name} has a value that is not a number`);
}

// Sum of squared deviations from m, two-pass (no catastrophic cancellation).
function ssd(xs: readonly number[], m: number): number {
  return sum(xs.map((x) => (x - m) * (x - m)));
}

export function oneVarStats(xs: readonly number[]): OneVarStats {
  checkList(xs, 'The list');
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  const m = mean(s);
  const dev = ssd(s, m);
  const h = Math.floor(n / 2);
  const lower = s.slice(0, h);
  const upper = s.slice(n % 2 === 1 ? h + 1 : h);
  return {
    n,
    mean: m,
    sum: sum(s),
    sumSq: sum(s.map((x) => x * x)),
    sx: n > 1 ? Math.sqrt(dev / (n - 1)) : NaN,
    sigmaX: Math.sqrt(dev / n),
    min: s[0]!,
    q1: n > 1 ? medianSorted(lower) : s[0]!,
    median: medianSorted(s),
    q3: n > 1 ? medianSorted(upper) : s[0]!,
    max: s[n - 1]!,
  };
}

export interface TwoVarStats {
  n: number;
  meanX: number;
  meanY: number;
  sumX: number;
  sumY: number;
  sumXY: number;
  sx: number;
  sy: number;
  sigmaX: number;
  sigmaY: number;
  /** Pearson correlation; NaN when either list is constant. */
  r: number;
}

export function checkPairs(xs: readonly number[], ys: readonly number[]): void {
  checkList(xs, 'The X list');
  checkList(ys, 'The Y list');
  if (xs.length !== ys.length) throw new MathError('Arguments', `X has ${xs.length} values but Y has ${ys.length}`);
}

export function twoVarStats(xs: readonly number[], ys: readonly number[]): TwoVarStats {
  checkPairs(xs, ys);
  const n = xs.length;
  const mx = mean(xs);
  const my = mean(ys);
  const sxx = ssd(xs, mx);
  const syy = ssd(ys, my);
  const sxy = sum(xs.map((x, i) => (x - mx) * (ys[i]! - my)));
  return {
    n,
    meanX: mx,
    meanY: my,
    sumX: sum(xs),
    sumY: sum(ys),
    sumXY: sum(xs.map((x, i) => x * ys[i]!)),
    sx: n > 1 ? Math.sqrt(sxx / (n - 1)) : NaN,
    sy: n > 1 ? Math.sqrt(syy / (n - 1)) : NaN,
    sigmaX: Math.sqrt(sxx / n),
    sigmaY: Math.sqrt(syy / n),
    r: sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN,
  };
}

/**
 * A list typed by the person: values separated by commas, semicolons or new lines. Each value
 * may be an expression ("1/3", "2pi", "x+1" with the session's variables). Errors name the item.
 */
export function parseList(text: string, session: MathSession): number[] {
  const items = text
    .split(/[,;\n]/)
    .map((t) => t.trim())
    .filter((t) => t !== '');
  if (items.length > LIST_MAX) throw new MathError('Arguments', `More than ${LIST_MAX} values`);
  return items.map((item, k) => {
    const r = evaluateMath(item, { session });
    if (!r.ok) throw new MathError(r.error.kind, `Item ${k + 1} (${item}): ${r.error.message}`);
    return toReal(r.value, `Item ${k + 1}`);
  });
}
