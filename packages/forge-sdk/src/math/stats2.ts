// packages/forge-sdk/src/math/stats2.ts
// Statistics 2 (M-39, F-39): t, χ², F, exponential, uniform and geometric distributions
// (AC-192), hypothesis tests (AC-193), confidence intervals (AC-194), one-way ANOVA and the
// slope t-test (AC-195), more descriptive statistics (AC-196) and the numbers behind the
// histogram and box plot (AC-198). Checked against SciPy reference values in m39.test.ts.

import { MathError } from './errors';
import { invnorm, lgamma, normcdf } from './prob';
import { mean, oneVarStats, sum } from './stats';

// --- special functions ---

const EPS = 1e-15;
const FPMIN = 1e-300;

/** Regularized lower incomplete gamma P(a, x). */
export function gammaP(a: number, x: number): number {
  if (!(a > 0) || !(x >= 0)) return NaN;
  if (x === 0) return 0;
  if (x < a + 1) {
    // Series.
    let ap = a;
    let del = 1 / a;
    let s = del;
    for (let n = 0; n < 10000; n++) {
      ap += 1;
      del *= x / ap;
      s += del;
      if (Math.abs(del) < Math.abs(s) * EPS) break;
    }
    return Math.min(1, s * Math.exp(-x + a * Math.log(x) - lgamma(a)));
  }
  return 1 - gammaQcf(a, x);
}

// Continued fraction for Q(a, x) (Lentz).
function gammaQcf(a: number, x: number): number {
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 10000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
}

/** Regularized incomplete beta I_x(a, b). */
export function betaI(x: number, a: number, b: number): number {
  if (!(a > 0) || !(b > 0) || !(x >= 0 && x <= 1)) return NaN;
  if (x === 0 || x === 1) return x;
  const lbt = lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log1p(-x);
  if (x < (a + 1) / (a + b + 2)) return (Math.exp(lbt) * betacf(x, a, b)) / a;
  return 1 - (Math.exp(lbt) * betacf(1 - x, b, a)) / b;
}

function betacf(x: number, a: number, b: number): number {
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m < 10000; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** x with cdf(x) = p by bisection on [lo, hi] (widened until it brackets). */
function invert(cdf: (x: number) => number, p: number, lo: number, hi: number): number {
  if (!(p > 0 && p < 1)) return p === 0 ? lo : p === 1 ? Infinity : NaN;
  let a = lo;
  let b = hi;
  for (let k = 0; k < 200 && cdf(b) < p; k++) b = b * 2 + 1;
  for (let k = 0; k < 200 && lo === -Infinity && cdf(a) > p; k++) a = a * 2 - 1;
  if (a === -Infinity) a = -1;
  for (let k = 0; k < 200 && cdf(a) > p; k++) a = a * 2 - 1;
  for (let k = 0; k < 300; k++) {
    const m = (a + b) / 2;
    if (cdf(m) < p) a = m;
    else b = m;
    if (b - a <= 1e-15 * Math.max(1, Math.abs(m))) break;
  }
  return (a + b) / 2;
}

const pos = (v: number) => v > 0 && Number.isFinite(v);

// --- AC-192: distributions ---

export function tpdf(x: number, df: number): number {
  if (!pos(df)) return NaN;
  return Math.exp(lgamma((df + 1) / 2) - lgamma(df / 2) - 0.5 * Math.log(df * Math.PI) - ((df + 1) / 2) * Math.log1p((x * x) / df));
}

/** P(T ≤ x), T ~ Student t with df degrees of freedom. */
export function tcdf(x: number, df: number): number {
  if (!pos(df) || Number.isNaN(x)) return NaN;
  if (x === Infinity) return 1;
  if (x === -Infinity) return 0;
  const tail = 0.5 * betaI(df / (df + x * x), df / 2, 0.5);
  return x > 0 ? 1 - tail : tail;
}

export function invt(p: number, df: number): number {
  if (!pos(df)) return NaN;
  if (p === 0.5) return 0;
  if (p < 0.5) return -invt(1 - p, df);
  return invert((x) => tcdf(x, df), p, 0, 10);
}

export function chi2pdf(x: number, k: number): number {
  if (!pos(k)) return NaN;
  if (x < 0) return 0;
  if (x === 0) return k === 2 ? 0.5 : k < 2 ? Infinity : 0;
  return Math.exp((k / 2 - 1) * Math.log(x) - x / 2 - (k / 2) * Math.LN2 - lgamma(k / 2));
}

export function chi2cdf(x: number, k: number): number {
  if (!pos(k)) return NaN;
  return x <= 0 ? 0 : gammaP(k / 2, x / 2);
}

export function invchi2(p: number, k: number): number {
  if (!pos(k)) return NaN;
  return invert((x) => chi2cdf(x, k), p, 0, Math.max(1, k));
}

export function fpdf(x: number, d1: number, d2: number): number {
  if (!pos(d1) || !pos(d2)) return NaN;
  if (x < 0) return 0;
  if (x === 0) return d1 < 2 ? Infinity : d1 === 2 ? 1 : 0;
  const lb = lgamma(d1 / 2) + lgamma(d2 / 2) - lgamma((d1 + d2) / 2);
  return Math.exp((d1 / 2) * Math.log(d1 / d2) + (d1 / 2 - 1) * Math.log(x) - ((d1 + d2) / 2) * Math.log1p((d1 * x) / d2) - lb);
}

export function fcdf(x: number, d1: number, d2: number): number {
  if (!pos(d1) || !pos(d2)) return NaN;
  return x <= 0 ? 0 : betaI((d1 * x) / (d1 * x + d2), d1 / 2, d2 / 2);
}

export function invf(p: number, d1: number, d2: number): number {
  if (!pos(d1) || !pos(d2)) return NaN;
  return invert((x) => fcdf(x, d1, d2), p, 0, 2);
}

export function exppdf(x: number, lambda: number): number {
  if (!pos(lambda)) return NaN;
  return x < 0 ? 0 : lambda * Math.exp(-lambda * x);
}

export function expcdf(x: number, lambda: number): number {
  if (!pos(lambda)) return NaN;
  return x <= 0 ? 0 : -Math.expm1(-lambda * x);
}

export function unifpdf(x: number, a: number, b: number): number {
  if (!(b > a)) return NaN;
  return x < a || x > b ? 0 : 1 / (b - a);
}

export function unifcdf(x: number, a: number, b: number): number {
  if (!(b > a)) return NaN;
  return x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
}

/** P(X = k), X = the trial of the first success (k = 1, 2, …). */
export function geompdf(p: number, k: number): number {
  if (!(p > 0 && p <= 1) || !Number.isInteger(k)) return NaN;
  return k < 1 ? 0 : p * Math.pow(1 - p, k - 1);
}

export function geomcdf(p: number, k: number): number {
  if (!(p > 0 && p <= 1) || !Number.isInteger(k)) return NaN;
  return k < 1 ? 0 : 1 - Math.pow(1 - p, k);
}

// --- AC-193: hypothesis tests ---

/** -1: less than, 0: two-sided (≠), 1: greater than. */
export type Tail = -1 | 0 | 1;

export function tailOf(v: number): Tail {
  if (v === -1 || v === 0 || v === 1) return v;
  throw new MathError('Arguments', 'The tail is 0 (two-sided), 1 (greater) or -1 (less)');
}

export interface TestResult {
  name: string;
  /** z, t, χ² or F. */
  statName: string;
  stat: number;
  df?: number;
  /** Second df for F. */
  df2?: number;
  p: number;
  /** Extra rows, e.g. the sample mean. */
  extra: { label: string; value: number }[];
}

function pFromZ(z: number, tail: Tail): number {
  if (tail === 1) return 1 - normcdf(z);
  if (tail === -1) return normcdf(z);
  return 2 * (1 - normcdf(Math.abs(z)));
}

function pFromT(t: number, df: number, tail: Tail): number {
  if (tail === 1) return 1 - tcdf(t, df);
  if (tail === -1) return tcdf(t, df);
  return Math.min(1, 2 * (1 - tcdf(Math.abs(t), df)));
}

function sample(xs: readonly number[], name: string, min = 2): { n: number; mean: number; sd: number } {
  if (xs.length < min) throw new MathError('Arguments', `${name} needs at least ${min} values`);
  const s = oneVarStats(xs);
  return { n: s.n, mean: s.mean, sd: s.sx };
}

export function zTest(xs: readonly number[], mu0: number, sigma: number, tail: Tail = 0): TestResult {
  if (!pos(sigma)) throw new MathError('Domain', 'σ must be above 0');
  const s = sample(xs, 'The list', 1);
  const z = (s.mean - mu0) / (sigma / Math.sqrt(s.n));
  return { name: 'z-test', statName: 'z', stat: z, p: pFromZ(z, tail), extra: [{ label: 'mean', value: s.mean }, { label: 'n', value: s.n }] };
}

export function tTest(xs: readonly number[], mu0: number, tail: Tail = 0): TestResult {
  const s = sample(xs, 'The list');
  if (s.sd === 0) throw new MathError('Domain', 'Every value is the same, so there is no spread to test');
  const t = (s.mean - mu0) / (s.sd / Math.sqrt(s.n));
  const df = s.n - 1;
  return { name: 't-test', statName: 't', stat: t, df, p: pFromT(t, df, tail), extra: [{ label: 'mean', value: s.mean }, { label: 'sx', value: s.sd }, { label: 'n', value: s.n }] };
}

/** Welch's t-test, or pooled variances when `pooled`. */
export function tTest2(a: readonly number[], b: readonly number[], tail: Tail = 0, pooled = false): TestResult {
  const s1 = sample(a, 'List 1');
  const s2 = sample(b, 'List 2');
  const v1 = s1.sd ** 2 / s1.n;
  const v2 = s2.sd ** 2 / s2.n;
  let se: number;
  let df: number;
  if (pooled) {
    const sp2 = ((s1.n - 1) * s1.sd ** 2 + (s2.n - 1) * s2.sd ** 2) / (s1.n + s2.n - 2);
    se = Math.sqrt(sp2 * (1 / s1.n + 1 / s2.n));
    df = s1.n + s2.n - 2;
  } else {
    se = Math.sqrt(v1 + v2);
    df = (v1 + v2) ** 2 / (v1 ** 2 / (s1.n - 1) + v2 ** 2 / (s2.n - 1));
  }
  if (!(se > 0)) throw new MathError('Domain', 'Both lists have no spread, so there is nothing to test');
  const t = (s1.mean - s2.mean) / se;
  return {
    name: pooled ? '2-sample t-test (pooled)' : '2-sample t-test (Welch)',
    statName: 't',
    stat: t,
    df,
    p: pFromT(t, df, tail),
    extra: [
      { label: 'mean 1', value: s1.mean },
      { label: 'mean 2', value: s2.mean },
    ],
  };
}

export function pairedTTest(a: readonly number[], b: readonly number[], tail: Tail = 0): TestResult {
  if (a.length !== b.length) throw new MathError('Arguments', `The lists have different lengths (${a.length} and ${b.length})`);
  const r = tTest(
    a.map((x, i) => x - b[i]!),
    0,
    tail,
  );
  return { ...r, name: 'paired t-test', extra: [{ label: 'mean difference', value: r.extra[0]!.value }, ...r.extra.slice(1)] };
}

function counts(x: number, n: number, what: string): void {
  if (!Number.isInteger(n) || n < 1 || !Number.isInteger(x) || x < 0 || x > n) {
    throw new MathError('Arguments', `${what}: successes x must be a whole number from 0 to n`);
  }
}

export function propZTest(x: number, n: number, p0: number, tail: Tail = 0): TestResult {
  counts(x, n, '1-prop z-test');
  if (!(p0 > 0 && p0 < 1)) throw new MathError('Domain', 'p0 must be between 0 and 1');
  const ph = x / n;
  const z = (ph - p0) / Math.sqrt((p0 * (1 - p0)) / n);
  return { name: '1-prop z-test', statName: 'z', stat: z, p: pFromZ(z, tail), extra: [{ label: 'p̂', value: ph }] };
}

export function propZTest2(x1: number, n1: number, x2: number, n2: number, tail: Tail = 0): TestResult {
  counts(x1, n1, '2-prop z-test');
  counts(x2, n2, '2-prop z-test');
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const pp = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(pp * (1 - pp) * (1 / n1 + 1 / n2));
  if (!(se > 0)) throw new MathError('Domain', 'The pooled proportion is 0 or 1, so there is no spread to test');
  const z = (p1 - p2) / se;
  return {
    name: '2-prop z-test',
    statName: 'z',
    stat: z,
    p: pFromZ(z, tail),
    extra: [
      { label: 'p̂1', value: p1 },
      { label: 'p̂2', value: p2 },
      { label: 'pooled p̂', value: pp },
    ],
  };
}

/** χ² goodness of fit. `expected` are counts, or proportions that are scaled to the total. */
export function chi2GoodnessOfFit(observed: readonly number[], expected: readonly number[]): TestResult {
  if (observed.length !== expected.length) throw new MathError('Arguments', 'Observed and expected have different lengths');
  if (observed.length < 2) throw new MathError('Arguments', 'Needs at least 2 categories');
  const total = sum(observed);
  const esum = sum(expected);
  if (!(esum > 0) || expected.some((e) => !(e > 0))) throw new MathError('Domain', 'Every expected value must be above 0');
  const e = Math.abs(esum - 1) < 1e-9 ? expected.map((p) => p * total) : expected.map((v) => (v * total) / esum);
  const chi2 = sum(observed.map((o, i) => (o - e[i]!) ** 2 / e[i]!));
  const df = observed.length - 1;
  return { name: 'χ² goodness of fit', statName: 'χ²', stat: chi2, df, p: 1 - chi2cdf(chi2, df), extra: [] };
}

export function chi2Independence(rows: readonly (readonly number[])[]): TestResult {
  const r = rows.length;
  const c = rows[0]?.length ?? 0;
  if (r < 2 || c < 2) throw new MathError('Arguments', 'Needs a table of at least 2 × 2 counts');
  const rowSum = rows.map((row) => sum(row));
  const colSum = Array.from({ length: c }, (_, j) => sum(rows.map((row) => row[j]!)));
  const total = sum(rowSum);
  let chi2 = 0;
  for (let i = 0; i < r; i++) {
    for (let j = 0; j < c; j++) {
      const e = (rowSum[i]! * colSum[j]!) / total;
      if (!(e > 0)) throw new MathError('Domain', 'A row or column of the table is all 0');
      chi2 += (rows[i]![j]! - e) ** 2 / e;
    }
  }
  const df = (r - 1) * (c - 1);
  return { name: 'χ² independence', statName: 'χ²', stat: chi2, df, p: 1 - chi2cdf(chi2, df), extra: [] };
}

// --- AC-194: confidence intervals ---

export interface Interval {
  name: string;
  lo: number;
  hi: number;
  estimate: number;
  margin: number;
  df?: number;
}

function level(c: number): number {
  if (!(c > 0 && c < 1)) throw new MathError('Domain', 'The confidence level is between 0 and 1, e.g. 0.95');
  return c;
}

const iv = (name: string, est: number, margin: number, df?: number): Interval =>
  df === undefined ? { name, lo: est - margin, hi: est + margin, estimate: est, margin } : { name, lo: est - margin, hi: est + margin, estimate: est, margin, df };

export function zInterval(xs: readonly number[], sigma: number, c = 0.95): Interval {
  if (!pos(sigma)) throw new MathError('Domain', 'σ must be above 0');
  const s = sample(xs, 'The list', 1);
  return iv('z-interval', s.mean, invnorm(1 - (1 - level(c)) / 2) * (sigma / Math.sqrt(s.n)));
}

export function tInterval(xs: readonly number[], c = 0.95): Interval {
  const s = sample(xs, 'The list');
  const df = s.n - 1;
  return iv('t-interval', s.mean, invt(1 - (1 - level(c)) / 2, df) * (s.sd / Math.sqrt(s.n)), df);
}

export function tInterval2(a: readonly number[], b: readonly number[], c = 0.95, pooled = false): Interval {
  const r = tTest2(a, b, 0, pooled);
  const s1 = sample(a, 'List 1');
  const s2 = sample(b, 'List 2');
  const se = (s1.mean - s2.mean) / r.stat;
  const est = s1.mean - s2.mean;
  const margin = invt(1 - (1 - level(c)) / 2, r.df!) * Math.abs(se);
  return iv(pooled ? '2-sample t-interval (pooled)' : '2-sample t-interval (Welch)', est, margin, r.df!);
}

export function propInterval(x: number, n: number, c = 0.95): Interval {
  counts(x, n, '1-prop interval');
  const p = x / n;
  return iv('1-prop z-interval', p, invnorm(1 - (1 - level(c)) / 2) * Math.sqrt((p * (1 - p)) / n));
}

export function propInterval2(x1: number, n1: number, x2: number, n2: number, c = 0.95): Interval {
  counts(x1, n1, '2-prop interval');
  counts(x2, n2, '2-prop interval');
  const p1 = x1 / n1;
  const p2 = x2 / n2;
  const se = Math.sqrt((p1 * (1 - p1)) / n1 + (p2 * (1 - p2)) / n2);
  return iv('2-prop z-interval', p1 - p2, invnorm(1 - (1 - level(c)) / 2) * se);
}

// --- AC-195: ANOVA and the slope t-test ---

export interface Anova {
  F: number;
  p: number;
  dfBetween: number;
  dfWithin: number;
  ssBetween: number;
  ssWithin: number;
  msBetween: number;
  msWithin: number;
}

export function anova(groups: readonly (readonly number[])[]): Anova {
  if (groups.length < 2) throw new MathError('Arguments', 'ANOVA needs at least 2 groups');
  if (groups.some((g) => g.length < 1)) throw new MathError('Arguments', 'Every group needs a value');
  const all = groups.flat();
  const N = all.length;
  const k = groups.length;
  if (N <= k) throw new MathError('Arguments', 'ANOVA needs more values than groups');
  const grand = mean(all);
  const ssB = sum(groups.map((g) => g.length * (mean(g) - grand) ** 2));
  const ssW = sum(groups.map((g) => {
    const m = mean(g);
    return sum(g.map((x) => (x - m) ** 2));
  }));
  const dfB = k - 1;
  const dfW = N - k;
  const msB = ssB / dfB;
  const msW = ssW / dfW;
  if (!(msW > 0)) throw new MathError('Domain', 'No spread inside the groups, so F is undefined');
  const F = msB / msW;
  return { F, p: 1 - fcdf(F, dfB, dfW), dfBetween: dfB, dfWithin: dfW, ssBetween: ssB, ssWithin: ssW, msBetween: msB, msWithin: msW };
}

export interface SlopeTest extends TestResult {
  slope: number;
  intercept: number;
  se: number;
  r2: number;
}

/** t-test of slope = 0 for y = a·x + b. */
export function linRegTTest(xs: readonly number[], ys: readonly number[], tail: Tail = 0): SlopeTest {
  if (xs.length !== ys.length) throw new MathError('Arguments', 'The lists have different lengths');
  const n = xs.length;
  if (n < 3) throw new MathError('Arguments', 'Needs at least 3 points');
  const mx = mean(xs);
  const my = mean(ys);
  const sxx = sum(xs.map((x) => (x - mx) ** 2));
  if (!(sxx > 0)) throw new MathError('Domain', 'All X values are the same');
  const sxy = sum(xs.map((x, i) => (x - mx) * (ys[i]! - my)));
  const syy = sum(ys.map((y) => (y - my) ** 2));
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const sse = sum(ys.map((y, i) => (y - (intercept + slope * xs[i]!)) ** 2));
  const df = n - 2;
  const s = Math.sqrt(sse / df);
  const se = s / Math.sqrt(sxx);
  const t = se > 0 ? slope / se : slope === 0 ? 0 : Infinity * Math.sign(slope);
  return {
    name: 'linear regression t-test',
    statName: 't',
    stat: t,
    df,
    p: se > 0 ? pFromT(t, df, tail) : 0,
    extra: [
      { label: 'slope a', value: slope },
      { label: 'intercept b', value: intercept },
      { label: 'SE of slope', value: se },
      { label: 's', value: s },
      { label: 'r²', value: syy > 0 ? (sxy * sxy) / (sxx * syy) : 1 },
    ],
    slope,
    intercept,
    se,
    r2: syy > 0 ? (sxy * sxy) / (sxx * syy) : 1,
  };
}

// --- AC-196: descriptive statistics ---

/** The most common values (all of them when tied), ascending. */
export function modes(xs: readonly number[]): number[] {
  if (xs.length === 0) throw new MathError('Arguments', 'The list is empty');
  const count = new Map<number, number>();
  for (const x of xs) count.set(x, (count.get(x) ?? 0) + 1);
  const top = Math.max(...count.values());
  return [...count.entries()].filter(([, c]) => c === top).map(([v]) => v).sort((a, b) => a - b);
}

/** p-th percentile (0–100), linear between closest ranks (the spreadsheet PERCENTILE.INC). */
export function percentile(xs: readonly number[], p: number): number {
  if (xs.length === 0) throw new MathError('Arguments', 'The list is empty');
  if (!(p >= 0 && p <= 100)) throw new MathError('Domain', 'The percentile is from 0 to 100');
  const s = [...xs].sort((a, b) => a - b);
  const h = ((s.length - 1) * p) / 100;
  const lo = Math.floor(h);
  return s[lo]! + (h - lo) * ((s[Math.min(lo + 1, s.length - 1)] ?? s[lo]!) - s[lo]!);
}

/** Sample skewness, adjusted (G1, as spreadsheets' SKEW). */
export function skewness(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 3) throw new MathError('Arguments', 'Skewness needs at least 3 values');
  const m = mean(xs);
  const m2 = sum(xs.map((x) => (x - m) ** 2)) / n;
  const m3 = sum(xs.map((x) => (x - m) ** 3)) / n;
  if (!(m2 > 0)) throw new MathError('Domain', 'Every value is the same');
  const g1 = m3 / m2 ** 1.5;
  return (Math.sqrt(n * (n - 1)) / (n - 2)) * g1;
}

/** Sample excess kurtosis, adjusted (G2, as spreadsheets' KURT). */
export function kurtosis(xs: readonly number[]): number {
  const n = xs.length;
  if (n < 4) throw new MathError('Arguments', 'Kurtosis needs at least 4 values');
  const m = mean(xs);
  const m2 = sum(xs.map((x) => (x - m) ** 2)) / n;
  const m4 = sum(xs.map((x) => (x - m) ** 4)) / n;
  if (!(m2 > 0)) throw new MathError('Domain', 'Every value is the same');
  const g2 = m4 / (m2 * m2) - 3;
  return ((n - 1) / ((n - 2) * (n - 3))) * ((n + 1) * g2 + 6);
}

export function weightedMean(xs: readonly number[], ws: readonly number[]): number {
  if (xs.length !== ws.length || xs.length === 0) throw new MathError('Arguments', 'Values and weights need the same, non-zero length');
  if (ws.some((w) => w < 0)) throw new MathError('Domain', 'Weights cannot be negative');
  const W = sum(ws);
  if (!(W > 0)) throw new MathError('Domain', 'The weights add up to 0');
  return sum(xs.map((x, i) => x * ws[i]!)) / W;
}

export interface Bin {
  lo: number;
  hi: number;
  count: number;
}

/** Most bins a histogram makes. */
export const MAX_BINS = 200;

/**
 * Equal-width bins [lo, lo + w), …; the last bin includes its upper edge. Default width by
 * Sturges' rule; default start at a multiple of the width.
 */
export function histogramBins(xs: readonly number[], width?: number, start?: number): Bin[] {
  if (xs.length === 0) throw new MathError('Arguments', 'The list is empty');
  const min = Math.min(...xs);
  const max = Math.max(...xs);
  let w = width;
  if (w === undefined) {
    const k = Math.ceil(Math.log2(xs.length) + 1);
    w = max > min ? niceWidth((max - min) / k) : 1;
  }
  if (!pos(w)) throw new MathError('Domain', 'The bin width must be above 0');
  const s = start ?? Math.floor(min / w) * w;
  if (s > min) throw new MathError('Domain', 'The first bin starts above the smallest value');
  const n = Math.max(1, Math.ceil((max - s) / w - 1e-12));
  if (n > MAX_BINS) throw new MathError('Arguments', `More than ${MAX_BINS} bins: use a wider bin`);
  const bins: Bin[] = Array.from({ length: n }, (_, i) => ({ lo: s + i * w!, hi: s + (i + 1) * w!, count: 0 }));
  for (const x of xs) {
    let i = Math.floor((x - s) / w);
    if (i >= n) i = n - 1;
    bins[i]!.count++;
  }
  return bins;
}

function niceWidth(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

export interface BoxPlot {
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  /** Whisker ends: the most extreme values inside 1.5 × IQR of the box. */
  lowWhisker: number;
  highWhisker: number;
  outliers: number[];
}

export function boxPlot(xs: readonly number[]): BoxPlot {
  const s = oneVarStats(xs);
  const iqr = s.q3 - s.q1;
  const loFence = s.q1 - 1.5 * iqr;
  const hiFence = s.q3 + 1.5 * iqr;
  const inside = xs.filter((x) => x >= loFence && x <= hiFence);
  return {
    min: s.min,
    q1: s.q1,
    median: s.median,
    q3: s.q3,
    max: s.max,
    lowWhisker: Math.min(...inside),
    highWhisker: Math.max(...inside),
    outliers: xs.filter((x) => x < loFence || x > hiFence).sort((a, b) => a - b),
  };
}
