// packages/forge-sdk/src/math/regress.ts
// Regressions on two lists (AC-101), in the forms handheld graphing calculators use:
//   linear       y = a·x + b
//   quadratic    y = a·x² + b·x + c       (least squares on x centred at its mean)
//   exponential  y = a·b^x                (straight line through (x, ln y); needs y > 0)
//   power        y = a·x^b                (line through (ln x, ln y); needs x > 0 and y > 0)
//   logarithmic  y = a + b·ln x           (line through (ln x, y); needs x > 0)
//   cubic        y = a·x³ + b·x² + c·x + d          (M-39, AC-199: least squares, x centred)
//   quartic      y = a·x⁴ + b·x³ + c·x² + d·x + e
//   logistic     y = c / (1 + a·e^(−b·x))           (needs y > 0; Levenberg–Marquardt)
//   sinusoidal   y = a·sin(b·x + c) + d             (period scan, then exact in a, c, d)
// r² is 1 − SSres/SStot of the straight-line fit that was actually solved, so for exponential
// and power it is measured on the logarithms, as those calculators report it. The M-39 fits
// report r² = 1 − SSres/SStot on y itself.

import { MathError } from './errors';
import { formatReal } from './format';
import { solveLinear } from './matrix';
import { checkPairs, mean, sum } from './stats';

export type RegressionKind = 'linear' | 'quadratic' | 'exponential' | 'power' | 'logarithmic' | 'cubic' | 'quartic' | 'logistic' | 'sinusoidal';

export const REGRESSION_KINDS: readonly RegressionKind[] = ['linear', 'quadratic', 'exponential', 'power', 'logarithmic', 'cubic', 'quartic', 'logistic', 'sinusoidal'];

export const REGRESSION_FORMS: Readonly<Record<RegressionKind, string>> = {
  linear: 'y = a·x + b',
  quadratic: 'y = a·x² + b·x + c',
  exponential: 'y = a·b^x',
  power: 'y = a·x^b',
  logarithmic: 'y = a + b·ln x',
  cubic: 'y = a·x³ + b·x² + c·x + d',
  quartic: 'y = a·x⁴ + b·x³ + c·x² + d·x + e',
  logistic: 'y = c / (1 + a·e^(−b·x))',
  sinusoidal: 'y = a·sin(b·x + c) + d',
};

/** The coefficient names of each form, in order. */
export const REGRESSION_COEFS: Readonly<Record<RegressionKind, readonly string[]>> = {
  linear: ['a', 'b'],
  quadratic: ['a', 'b', 'c'],
  exponential: ['a', 'b'],
  power: ['a', 'b'],
  logarithmic: ['a', 'b'],
  cubic: ['a', 'b', 'c', 'd'],
  quartic: ['a', 'b', 'c', 'd', 'e'],
  logistic: ['a', 'b', 'c'],
  sinusoidal: ['a', 'b', 'c', 'd'],
};

export interface Regression {
  kind: RegressionKind;
  a: number;
  b: number;
  /** Quadratic, cubic, quartic, logistic, sinusoidal. */
  c?: number;
  /** Cubic, quartic, sinusoidal. */
  d?: number;
  /** Quartic. */
  e?: number;
  r2: number;
  /** Correlation coefficient of the straight-line fit (not for quadratic). */
  r?: number;
  /** The fitted curve in the engine's syntax, ready to graph: "2.5*x + 1". */
  expression: string;
  predict: (x: number) => number;
}

interface LineFit {
  slope: number;
  intercept: number;
  r2: number;
  r: number;
}

function fitLine(xs: readonly number[], ys: readonly number[]): LineFit {
  const mx = mean(xs);
  const my = mean(ys);
  const sxx = sum(xs.map((x) => (x - mx) ** 2));
  const syy = sum(ys.map((y) => (y - my) ** 2));
  const sxy = sum(xs.map((x, i) => (x - mx) * (ys[i]! - my)));
  if (sxx === 0) throw new MathError('Domain', 'All X values are the same, so there is no fit');
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  if (syy === 0) return { slope, intercept, r2: 1, r: NaN };
  const r = sxy / Math.sqrt(sxx * syy);
  return { slope, intercept, r2: Math.min(1, r * r), r };
}

function rSquared(ys: readonly number[], fitted: readonly number[]): number {
  const my = mean(ys);
  const tot = sum(ys.map((y) => (y - my) ** 2));
  const res = sum(ys.map((y, i) => (y - fitted[i]!) ** 2));
  return tot === 0 ? (res === 0 ? 1 : 0) : Math.max(0, 1 - res / tot);
}

function num(v: number): string {
  const s = formatReal(v);
  return v < 0 || s.includes('e') ? `(${s})` : s;
}

/** "a*x^2 + b*x + c" with signs folded: "2*x - 3" rather than "2*x + -3". */
function polyText(terms: Array<[number, string]>): string {
  let out = '';
  for (const [coef, suffix] of terms) {
    if (coef === 0) continue;
    const mag = formatReal(Math.abs(coef));
    const body = suffix ? `${mag}*${suffix}` : mag;
    if (out === '') out = coef < 0 ? `-${body}` : body;
    else out += coef < 0 ? ` - ${body}` : ` + ${body}`;
  }
  return out === '' ? '0' : out;
}

function requirePositive(vs: readonly number[], what: string, kind: RegressionKind): void {
  if (vs.some((v) => v <= 0)) throw new MathError('Domain', `A ${kind} fit needs every ${what} value above 0`);
}

export interface RegressOptions {
  /** Degree mode: a sinusoidal fit's b and c are written in degrees so sin() graphs right. */
  deg?: boolean;
}

const MIN_POINTS: Partial<Record<RegressionKind, number>> = { quadratic: 3, cubic: 4, quartic: 5, logistic: 3, sinusoidal: 4 };

export function regress(kind: RegressionKind, xs: readonly number[], ys: readonly number[], opts: RegressOptions = {}): Regression {
  checkPairs(xs, ys);
  const need = MIN_POINTS[kind] ?? 2;
  if (xs.length < need) throw new MathError('Arguments', `A ${kind} fit needs at least ${need} points`);
  switch (kind) {
    case 'linear': {
      const f = fitLine(xs, ys);
      const a = f.slope;
      const b = f.intercept;
      return { kind, a, b, r2: f.r2, r: f.r, expression: polyText([[a, 'x'], [b, '']]), predict: (x) => a * x + b };
    }
    case 'quadratic': {
      // Centre x first: normal equations on raw x are badly conditioned for x near 2000.
      const m = mean(xs);
      const t = xs.map((x) => x - m);
      const s = (p: number) => sum(t.map((v) => v ** p));
      const sy = (p: number) => sum(t.map((v, i) => v ** p * ys[i]!));
      let p: number[];
      try {
        p = solveLinear(
          [
            [s(4), s(3), s(2)],
            [s(3), s(2), s(1)],
            [s(2), s(1), xs.length],
          ],
          [sy(2), sy(1), sy(0)],
        );
      } catch {
        throw new MathError('Domain', 'A quadratic fit needs at least 3 different X values');
      }
      const [A, B, C] = p as [number, number, number];
      // y = A(x−m)² + B(x−m) + C, expanded.
      const a = A;
      const b = B - 2 * A * m;
      const c = A * m * m - B * m + C;
      const predict = (x: number) => A * (x - m) ** 2 + B * (x - m) + C;
      return {
        kind,
        a,
        b,
        c,
        r2: rSquared(ys, xs.map(predict)),
        expression: polyText([[a, 'x^2'], [b, 'x'], [c, '']]),
        predict,
      };
    }
    case 'exponential': {
      requirePositive(ys, 'Y', kind);
      const f = fitLine(xs, ys.map(Math.log));
      const a = Math.exp(f.intercept);
      const b = Math.exp(f.slope);
      return { kind, a, b, r2: f.r2, r: f.r, expression: `${num(a)}*${num(b)}^x`, predict: (x) => a * b ** x };
    }
    case 'power': {
      requirePositive(xs, 'X', kind);
      requirePositive(ys, 'Y', kind);
      const f = fitLine(xs.map(Math.log), ys.map(Math.log));
      const a = Math.exp(f.intercept);
      const b = f.slope;
      return { kind, a, b, r2: f.r2, r: f.r, expression: `${num(a)}*x^${num(b)}`, predict: (x) => a * x ** b };
    }
    case 'logarithmic': {
      requirePositive(xs, 'X', kind);
      const f = fitLine(xs.map(Math.log), ys);
      const a = f.intercept;
      const b = f.slope;
      return { kind, a, b, r2: f.r2, r: f.r, expression: polyText([[a, ''], [b, 'ln(x)']]), predict: (x) => a + b * Math.log(x) };
    }
    case 'cubic':
    case 'quartic': {
      const deg = kind === 'cubic' ? 3 : 4;
      const p = polyFit(xs, ys, deg, kind);
      const predict = (x: number) => p.reduce((t, c) => t * x + c, 0);
      const names = ['x^4', 'x^3', 'x^2', 'x', ''].slice(4 - deg);
      const fit: Regression = {
        kind,
        a: p[0]!,
        b: p[1]!,
        c: p[2]!,
        d: p[3]!,
        r2: rSquared(ys, xs.map(predict)),
        expression: polyText(p.map((c, i) => [c, names[i]!] as [number, string])),
        predict,
      };
      if (deg === 4) fit.e = p[4]!;
      return fit;
    }
    case 'logistic':
      return logisticFit(xs, ys);
    case 'sinusoidal':
      return sineFit(xs, ys, opts.deg === true);
  }
}

/**
 * Least-squares polynomial, highest power first. x is centred and scaled to [-1, 1] before the
 * normal equations (raw powers of x near 2000 are hopeless), then the result is expanded back.
 */
function polyFit(xs: readonly number[], ys: readonly number[], deg: number, kind: RegressionKind): number[] {
  if (new Set(xs).size <= deg) throw new MathError('Domain', `A ${kind} fit needs at least ${deg + 1} different X values`);
  const m = mean(xs);
  const h = Math.max(...xs.map((x) => Math.abs(x - m))) || 1;
  const t = xs.map((x) => (x - m) / h);
  const n = deg + 1;
  // Normal equations for q[0] + q[1]·t + … + q[deg]·t^deg.
  const A = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => sum(t.map((v) => v ** (i + j)))));
  const rhs = Array.from({ length: n }, (_, i) => sum(t.map((v, k) => v ** i * ys[k]!)));
  let q: number[];
  try {
    q = solveLinear(A, rhs);
  } catch {
    throw new MathError('Domain', `A ${kind} fit needs at least ${deg + 1} different X values`);
  }
  // Σ q_i ((x − m)/h)^i expanded into powers of x (ascending), via the binomial theorem.
  const asc = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k <= i; k++) asc[k]! += (q[i]! * binom(i, k) * (-m) ** (i - k)) / h ** i;
  }
  return asc.reverse();
}

function binom(n: number, k: number): number {
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

const sse = (ys: readonly number[], f: (i: number) => number) => sum(ys.map((y, i) => (y - f(i)) ** 2));

/** Golden-section minimum of f on [lo, hi]. */
function goldenMin(f: (v: number) => number, lo: number, hi: number, iters = 120): number {
  const g = (Math.sqrt(5) - 1) / 2;
  let a = lo;
  let b = hi;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = f(c);
  let fd = f(d);
  for (let k = 0; k < iters && b - a > 1e-14 * (Math.abs(a) + Math.abs(b)); k++) {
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
  return (a + b) / 2;
}

/** Levenberg–Marquardt on model(params, x) with a forward-difference Jacobian. */
function levenbergMarquardt(model: (p: readonly number[], x: number) => number, p0: readonly number[], xs: readonly number[], ys: readonly number[]): number[] {
  let p = [...p0];
  const cost = (q: readonly number[]) => sse(ys, (i) => model(q, xs[i]!));
  let c = cost(p);
  let lambda = 1e-3;
  for (let iter = 0; iter < 500; iter++) {
    const r = ys.map((y, i) => y - model(p, xs[i]!));
    const J = xs.map((x) =>
      p.map((v, j) => {
        const h = 1e-7 * Math.max(1, Math.abs(v));
        const q = [...p];
        q[j] = v + h;
        return (model(q, x) - model(p, x)) / h;
      }),
    );
    const n = p.length;
    const JtJ = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => sum(J.map((row) => row[i]! * row[j]!))));
    const Jtr = Array.from({ length: n }, (_, i) => sum(J.map((row, k) => row[i]! * r[k]!)));
    let improved = false;
    for (let tries = 0; tries < 30; tries++) {
      const A = JtJ.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) + 1e-300 : v)));
      let step: number[];
      try {
        step = solveLinear(A, Jtr);
      } catch {
        lambda *= 10;
        continue;
      }
      const q = p.map((v, i) => v + step[i]!);
      const cq = cost(q);
      if (Number.isFinite(cq) && cq < c) {
        const rel = (c - cq) / Math.max(c, 1e-300);
        p = q;
        c = cq;
        lambda = Math.max(lambda / 10, 1e-12);
        improved = true;
        if (rel < 1e-15) return p;
        break;
      }
      lambda *= 10;
    }
    if (!improved) break;
  }
  return p;
}

function logisticFit(xs: readonly number[], ys: readonly number[]): Regression {
  requirePositive(ys, 'Y', 'logistic');
  // Start: for a ceiling c above max y, ln(c/y − 1) = ln a − b·x is a line; pick the best c.
  const ymax = Math.max(...ys);
  const lineFor = (c: number) => {
    const f = fitLine(xs, ys.map((y) => Math.log(c / y - 1)));
    return { a: Math.exp(f.intercept), b: -f.slope, c };
  };
  const costOf = (g: { a: number; b: number; c: number }) => sse(ys, (i) => g.c / (1 + g.a * Math.exp(-g.b * xs[i]!)));
  const u = goldenMin((t) => costOf(lineFor(ymax * (1 + Math.exp(t)))), -12, 5);
  const g = lineFor(ymax * (1 + Math.exp(u)));
  const model = (p: readonly number[], x: number) => p[2]! / (1 + p[0]! * Math.exp(-p[1]! * x));
  const [a, b, c] = levenbergMarquardt(model, [g.a, g.b, g.c], xs, ys) as [number, number, number];
  if (![a, b, c].every(Number.isFinite)) throw new MathError('Domain', 'No logistic curve fits these points');
  const predict = (x: number) => model([a, b, c], x);
  return {
    kind: 'logistic',
    a,
    b,
    c,
    r2: rSquared(ys, xs.map(predict)),
    expression: `${num(c)}/(1 + ${num(a)}*e^(${num(-b)}*x))`,
    predict,
  };
}

function sineFit(xs: readonly number[], ys: readonly number[], deg: boolean): Regression {
  if (new Set(xs).size < 4) throw new MathError('Domain', 'A sinusoidal fit needs at least 4 different X values');
  // For a fixed frequency b, y = p·sin(bx) + q·cos(bx) + d is linear: solve it exactly and
  // search b alone (variable projection).
  const solveAt = (b: number): { p: number; q: number; d: number; cost: number } => {
    const cols = xs.map((x) => [Math.sin(b * x), Math.cos(b * x), 1]);
    const A = [0, 1, 2].map((i) => [0, 1, 2].map((j) => sum(cols.map((r) => r[i]! * r[j]!))));
    const rhs = [0, 1, 2].map((i) => sum(cols.map((r, k) => r[i]! * ys[k]!)));
    try {
      const [p, q, d] = solveLinear(A, rhs) as [number, number, number];
      return { p, q, d, cost: sse(ys, (k) => p * cols[k]![0]! + q * cols[k]![1]! + d) };
    } catch {
      return { p: 0, q: 0, d: mean(ys), cost: Infinity };
    }
  };
  const sorted = [...new Set(xs)].sort((a, b) => a - b);
  const span = sorted[sorted.length - 1]! - sorted[0]!;
  let minGap = Infinity;
  for (let i = 1; i < sorted.length; i++) minGap = Math.min(minGap, sorted[i]! - sorted[i - 1]!);
  // From one cycle over twice the span up to the Nyquist limit of the closest points.
  const bLo = Math.PI / span;
  const bHi = Math.PI / minGap;
  const N = 4000;
  let best = 0;
  let bestCost = Infinity;
  const grid = Array.from({ length: N + 1 }, (_, i) => bLo + ((bHi - bLo) * i) / N);
  for (let i = 0; i <= N; i++) {
    const c = solveAt(grid[i]!).cost;
    if (c < bestCost) {
      bestCost = c;
      best = i;
    }
  }
  const b = goldenMin((v) => solveAt(v).cost, grid[Math.max(0, best - 1)]!, grid[Math.min(N, best + 1)]!);
  const s = solveAt(b);
  if (!Number.isFinite(s.cost)) throw new MathError('Domain', 'No sine curve fits these points');
  const a = Math.hypot(s.p, s.q);
  const phase = Math.atan2(s.q, s.p);
  const d = s.d;
  const predict = (x: number) => a * Math.sin(b * x + phase) + d;
  const k = deg ? 180 / Math.PI : 1;
  const bOut = b * k;
  const cOut = phase * k;
  return {
    kind: 'sinusoidal',
    a,
    b: bOut,
    c: cOut,
    d,
    r2: rSquared(ys, xs.map(predict)),
    expression: `${formatReal(a)}*sin(${formatReal(bOut)}*x ${cOut < 0 ? '-' : '+'} ${formatReal(Math.abs(cOut))})${d < 0 ? ' - ' : ' + '}${formatReal(Math.abs(d))}`,
    predict,
  };
}
