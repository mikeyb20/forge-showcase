// packages/forge-sdk/src/math/collections.ts
// Lists and matrices inside expressions (M-33, AC-159, AC-160): arithmetic lifted from
// scalars, and the functions that take or give a list or matrix (statistics, matrices,
// regressions, polynomial roots). Each one calls the same code as the M-30 Tools panel
// (stats.ts, matrix.ts, regress.ts, solve.ts), so a typed line and the panel agree.
//
// Rules, as on handheld calculators:
//   list ⊕ number and number ⊕ list apply to each item; list ⊕ list pairs items (same length)
//   matrix ± matrix, matrix × matrix (or × list as a column), number × matrix, matrix / number
//   matrix ^ n repeats the product; ^ -1 is the inverse

import { MathError } from './errors';
import {
  balanceAfter,
  effectiveRate,
  irr,
  nominalRate,
  npv,
  sumInterest,
  sumPrincipal,
  tvmFv,
  tvmI,
  tvmN,
  tvmPmt,
  tvmPv,
  type TvmOptions,
} from './finance';
import { qAddSub, qCompare, qDiv as unitDiv, qMul as unitMul, qNeg as unitNeg, qPow as unitPow, type MathQuantity } from './units';
import { det, identity, inverse, matAdd, matMul, matScale, matSub, rref, solveLinear, transpose, type Matrix } from './matrix';
import { regress, type RegressionKind } from './regress';
import { polyRoots } from './solve';
import { checkPairs, median, oneVarStats, sum as fsum, twoVarStats } from './stats';
import {
  anova,
  boxPlot,
  chi2GoodnessOfFit,
  chi2Independence,
  kurtosis,
  linRegTTest,
  modes,
  pairedTTest,
  percentile,
  propInterval,
  propInterval2,
  propZTest,
  propZTest2,
  skewness,
  tailOf,
  tInterval,
  tInterval2,
  tTest,
  tTest2,
  weightedMean,
  zInterval,
  zTest,
  type Interval,
  type TestResult,
} from './stats2';
import {
  add,
  div,
  isComplex,
  isExpr,
  isList,
  isMatrix,
  isQuantityValue,
  isScalar,
  mul,
  neg,
  pow,
  sub,
  toReal,
  type MathExpr,
  type MathList,
  type MathMatrix,
  type MathScalar,
  type MathValue,
} from './values';

/** Most items a list may hold, so one line cannot build a huge value. */
export const LIST_MAX_ITEMS = 100_000;

export function makeList(items: readonly MathScalar[]): MathList {
  if (items.length > LIST_MAX_ITEMS) throw new MathError('Arguments', `A list holds at most ${LIST_MAX_ITEMS} items`);
  return { kind: 'list', items };
}

export function makeMatrix(rows: readonly (readonly number[])[]): MathMatrix {
  return { kind: 'matrix', rows };
}

/** The real numbers of a list, or an error naming the function. */
export function realItems(v: MathValue, name: string): number[] {
  if (!isList(v)) throw new MathError('Arguments', `${name} needs a list such as [1, 2, 3]`);
  return v.items.map((x) => toReal(x, `${name} item`));
}

function asMatrix(v: MathValue, name: string): Matrix {
  if (!isMatrix(v)) throw new MathError('Arguments', `${name} needs a matrix such as [[1, 2], [3, 4]]`);
  return v.rows.map((r) => r.slice());
}

// --- arithmetic ---

type ScalarOp = (a: MathScalar, b: MathScalar) => MathScalar;

function zipLists(a: MathList, b: MathList, op: ScalarOp): MathList {
  if (a.items.length !== b.items.length) {
    throw new MathError('Arguments', `Lists of different lengths (${a.items.length} and ${b.items.length})`);
  }
  return makeList(a.items.map((x, i) => op(x, b.items[i]!)));
}

function realScalar(v: MathScalar, what: string): number {
  return toReal(v, what);
}

function elementwise(a: MathValue, b: MathValue, op: ScalarOp, sym: string): MathValue {
  if (isScalar(a) && isScalar(b)) return op(a, b);
  if (isQuantityValue(a) || isQuantityValue(b)) {
    throw new MathError('Arguments', `Cannot use ${sym} between a ${kindName(a)} and a ${kindName(b)}`);
  }
  if (isExpr(a) || isExpr(b)) {
    const e = isExpr(a) ? a : (b as MathExpr);
    throw new MathError('Arguments', `${e.text} is an expression: put the whole line in simplify(…), or define f(x) = …`);
  }
  if (isList(a) && isList(b)) return zipLists(a, b, op);
  if (isList(a) && isScalar(b)) return makeList(a.items.map((x) => op(x, b)));
  if (isScalar(a) && isList(b)) return makeList(b.items.map((y) => op(a, y)));
  throw new MathError('Arguments', `Cannot use ${sym} between a ${kindName(a)} and a ${kindName(b)}`);
}

export function kindName(v: MathValue): string {
  return isScalar(v) ? 'number' : v.kind === 'expr' ? 'expression' : v.kind === 'quantity' ? 'value with units' : v.kind;
}

/** A list as a column vector, for matrix × list. */
function column(l: MathList): Matrix {
  return l.items.map((x) => [toReal(x, 'A vector')]);
}

/** Real numbers and quantities (M-38): the unit-aware path, or null when it does not apply. */
function unitsPair(a: MathValue, b: MathValue): [MathQuantity | number, MathQuantity | number] | null {
  if (!isQuantityValue(a) && !isQuantityValue(b)) return null;
  const ok = (v: MathValue) => isQuantityValue(v) || typeof v === 'number';
  if (!ok(a) || !ok(b)) return null;
  return [a as MathQuantity | number, b as MathQuantity | number];
}

export function vAdd(a: MathValue, b: MathValue): MathValue {
  const u = unitsPair(a, b);
  if (u) return qAddSub(u[0], u[1], 1);
  if (isMatrix(a) && isMatrix(b)) return makeMatrix(matAdd(asMatrix(a, '+'), asMatrix(b, '+')));
  return elementwise(a, b, add, '+');
}

export function vSub(a: MathValue, b: MathValue): MathValue {
  const u = unitsPair(a, b);
  if (u) return qAddSub(u[0], u[1], -1);
  if (isMatrix(a) && isMatrix(b)) return makeMatrix(matSub(asMatrix(a, '-'), asMatrix(b, '-')));
  return elementwise(a, b, sub, '-');
}

export function vMul(a: MathValue, b: MathValue): MathValue {
  const u = unitsPair(a, b);
  if (u) return unitMul(u[0], u[1]);
  if (isMatrix(a) && isMatrix(b)) return makeMatrix(matMul(asMatrix(a, '×'), asMatrix(b, '×')));
  if (isMatrix(a) && isList(b)) return makeList(matMul(asMatrix(a, '×'), column(b)).map((r) => r[0]!));
  if (isMatrix(a) && isScalar(b)) return makeMatrix(matScale(asMatrix(a, '×'), realScalar(b, 'A matrix factor')));
  if (isScalar(a) && isMatrix(b)) return makeMatrix(matScale(asMatrix(b, '×'), realScalar(a, 'A matrix factor')));
  return elementwise(a, b, mul, '×');
}

export function vDiv(a: MathValue, b: MathValue): MathValue {
  const u = unitsPair(a, b);
  if (u) return unitDiv(u[0], u[1]);
  if (isMatrix(a) && isScalar(b)) {
    const k = realScalar(b, 'A matrix divisor');
    if (k === 0) throw new MathError('DivideByZero', 'Cannot divide by 0');
    return makeMatrix(matScale(asMatrix(a, '/'), 1 / k));
  }
  if (isMatrix(b)) throw new MathError('Arguments', 'Cannot divide by a matrix; multiply by inv(B)');
  return elementwise(a, b, div, '/');
}

export function vNeg(a: MathValue): MathValue {
  if (isScalar(a)) return neg(a);
  if (isQuantityValue(a)) return unitNeg(a);
  if (isList(a)) return makeList(a.items.map((x) => neg(x)));
  if (isExpr(a)) return elementwise(a, 0, sub, '-');
  return makeMatrix(a.rows.map((r) => r.map((x) => -x)));
}

export function vPow(a: MathValue, b: MathValue, allowComplex: boolean): MathValue {
  if (isQuantityValue(a)) return unitPow(a, toReal(b, 'A power of a value with units'));
  if (isQuantityValue(b)) throw new MathError('Arguments', 'A power cannot have units');
  if (isMatrix(a)) {
    const n = isScalar(b) ? realScalar(b, 'A matrix power') : NaN;
    if (!Number.isInteger(n) || Math.abs(n) > 1024) throw new MathError('Arguments', 'A matrix power must be a whole number up to 1024');
    let base = asMatrix(a, '^');
    if (base.length !== base[0]!.length) throw new MathError('Arguments', 'Only a square matrix has powers');
    if (n < 0) base = inverse(base);
    let result = identity(base.length);
    let k = Math.abs(n);
    while (k > 0) {
      if (k & 1) result = matMul(result, base);
      k >>>= 1;
      if (k > 0) base = matMul(base, base);
    }
    return makeMatrix(result);
  }
  return elementwise(a, b, (x, y) => pow(x, y, allowComplex), '^');
}

/** Real comparison: 1 for true, 0 for false; lists compare item by item. */
export function vCompare(op: string, a: MathValue, b: MathValue): MathValue {
  const u = unitsPair(a, b);
  if (u) {
    const c = qCompare(u[0], u[1]);
    const t = op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : op === '>=' ? c >= 0 : op === '==' ? c === 0 : c !== 0;
    return t ? 1 : 0;
  }
  const cmp = (x: MathScalar, y: MathScalar): MathScalar => {
    if (op === '==' || op === '!=') {
      const same = isComplex(x) || isComplex(y) ? equalComplex(x, y) : x === y;
      return (op === '==') === same ? 1 : 0;
    }
    const l = toReal(x, op);
    const r = toReal(y, op);
    const t = op === '<' ? l < r : op === '<=' ? l <= r : op === '>' ? l > r : l >= r;
    return t ? 1 : 0;
  };
  if (isMatrix(a) || isMatrix(b)) {
    if (op !== '==' && op !== '!=') throw new MathError('Arguments', `Cannot use ${op} on a matrix`);
    const same = isMatrix(a) && isMatrix(b) && JSON.stringify(a.rows) === JSON.stringify(b.rows);
    return (op === '==') === same ? 1 : 0;
  }
  return elementwise(a, b, cmp, op);
}

function equalComplex(x: MathScalar, y: MathScalar): boolean {
  const [a, b] = typeof x === 'number' ? [x, 0] : [x.re, x.im];
  const [c, d] = typeof y === 'number' ? [y, 0] : [y.re, y.im];
  return a === c && b === d;
}

// --- functions on lists and matrices ---

export interface CollectionFunction {
  min: number;
  max: number;
  /** One line for help text and the Assistant: what it takes and gives. */
  help: string;
  /** env.deg: degree mode (the sinusoidal fit writes b and c in degrees). */
  fn: (args: MathValue[], env?: { deg: boolean }) => MathValue;
}

// --- Statistics 2 (M-39): tests, intervals, ANOVA, more descriptive statistics ---

const opt = (a: MathValue[], i: number, name: string, def: number) => (a.length > i ? toReal(a[i]!, name) : def);
const tailArg = (a: MathValue[], i: number) => tailOf(opt(a, i, 'tail', 0));
const testList = (r: TestResult) => makeList(r.df === undefined ? [r.stat, r.p] : [r.stat, r.df, r.p]);
const ivList = (r: Interval) => makeList([r.lo, r.hi]);
const items = (v: MathValue, name: string) => realItems(v, name);

const STATS2_FUNCTIONS: Readonly<Record<string, CollectionFunction>> = {
  // AC-196 descriptive
  mode: {
    min: 1,
    max: 1,
    help: 'mode(list) most common value (a list of them when tied)',
    fn: (a) => {
      const m = modes(items(a[0]!, 'mode'));
      return m.length === 1 ? m[0]! : makeList(m);
    },
  },
  percentile: { min: 2, max: 2, help: 'percentile(list, p) p-th percentile, p from 0 to 100 (linear between ranks)', fn: (a) => percentile(items(a[0]!, 'percentile'), toReal(a[1]!, 'percentile')) },
  iqr: { min: 1, max: 1, help: 'iqr(list) Q3 − Q1 (calculator quartiles)', fn: (a) => {
    const s = oneVarStats(nonEmpty(items(a[0]!, 'iqr'), 'iqr'));
    return s.q3 - s.q1;
  } },
  skewness: { min: 1, max: 1, help: 'skewness(list) sample skewness (adjusted, as spreadsheets)', fn: (a) => skewness(items(a[0]!, 'skewness')) },
  kurtosis: { min: 1, max: 1, help: 'kurtosis(list) sample excess kurtosis (adjusted, as spreadsheets)', fn: (a) => kurtosis(items(a[0]!, 'kurtosis')) },
  wmean: { min: 2, max: 2, help: 'wmean(values, weights) weighted mean', fn: (a) => weightedMean(items(a[0]!, 'wmean'), items(a[1]!, 'wmean')) },
  freq: {
    min: 1,
    max: 1,
    help: 'freq(list) frequency table: matrix of [value, count] rows, smallest value first',
    fn: (a) => {
      const xs = nonEmpty(items(a[0]!, 'freq'), 'freq');
      const count = new Map<number, number>();
      for (const x of xs) count.set(x, (count.get(x) ?? 0) + 1);
      return makeMatrix([...count.entries()].sort((p, q) => p[0] - q[0]).map(([v, c]) => [v, c]));
    },
  },
  boxplot: {
    min: 1,
    max: 1,
    help: 'boxplot(list) → [min, Q1, median, Q3, max]; outliers are beyond 1.5 × IQR',
    fn: (a) => {
      const b = boxPlot(nonEmpty(items(a[0]!, 'boxplot'), 'boxplot'));
      return makeList([b.min, b.q1, b.median, b.q3, b.max]);
    },
  },
  // AC-193 tests: tail 0 = two-sided (≠), 1 = greater, -1 = less
  ztest: { min: 3, max: 4, help: 'ztest(list, μ0, σ, tail = 0) → [z, p]; tail 0 is ≠, 1 is >, -1 is <', fn: (a) => testList(zTest(items(a[0]!, 'ztest'), toReal(a[1]!, 'μ0'), toReal(a[2]!, 'σ'), tailArg(a, 3))) },
  ttest: { min: 2, max: 3, help: 'ttest(list, μ0, tail = 0) → [t, df, p]', fn: (a) => testList(tTest(items(a[0]!, 'ttest'), toReal(a[1]!, 'μ0'), tailArg(a, 2))) },
  ttest2: {
    min: 2,
    max: 4,
    help: 'ttest2(list1, list2, tail = 0, pooled = 0) → [t, df, p]; Welch unless pooled is 1',
    fn: (a) => testList(tTest2(items(a[0]!, 'ttest2'), items(a[1]!, 'ttest2'), tailArg(a, 2), opt(a, 3, 'pooled', 0) !== 0)),
  },
  pairedttest: { min: 2, max: 3, help: 'pairedttest(before, after, tail = 0) → [t, df, p] on before − after', fn: (a) => testList(pairedTTest(items(a[0]!, 'pairedttest'), items(a[1]!, 'pairedttest'), tailArg(a, 2))) },
  propztest: { min: 3, max: 4, help: 'propztest(x, n, p0, tail = 0) → [z, p] for x successes out of n', fn: (a) => testList(propZTest(toReal(a[0]!, 'x'), toReal(a[1]!, 'n'), toReal(a[2]!, 'p0'), tailArg(a, 3))) },
  propztest2: {
    min: 4,
    max: 5,
    help: 'propztest2(x1, n1, x2, n2, tail = 0) → [z, p]',
    fn: (a) => testList(propZTest2(toReal(a[0]!, 'x1'), toReal(a[1]!, 'n1'), toReal(a[2]!, 'x2'), toReal(a[3]!, 'n2'), tailArg(a, 4))),
  },
  chi2gof: { min: 2, max: 2, help: 'chi2gof(observed, expected) → [χ², df, p]; expected as counts or proportions', fn: (a) => testList(chi2GoodnessOfFit(items(a[0]!, 'chi2gof'), items(a[1]!, 'chi2gof'))) },
  chi2test: { min: 1, max: 1, help: 'chi2test([[a, b], [c, d]]) χ² test of independence → [χ², df, p]', fn: (a) => testList(chi2Independence(asMatrix(a[0]!, 'chi2test'))) },
  // AC-194 intervals
  zinterval: { min: 2, max: 3, help: 'zinterval(list, σ, C = 0.95) → [low, high]', fn: (a) => ivList(zInterval(items(a[0]!, 'zinterval'), toReal(a[1]!, 'σ'), opt(a, 2, 'C', 0.95))) },
  tinterval: { min: 1, max: 2, help: 'tinterval(list, C = 0.95) → [low, high]', fn: (a) => ivList(tInterval(items(a[0]!, 'tinterval'), opt(a, 1, 'C', 0.95))) },
  tinterval2: {
    min: 2,
    max: 4,
    help: 'tinterval2(list1, list2, C = 0.95, pooled = 0) → [low, high] for μ1 − μ2',
    fn: (a) => ivList(tInterval2(items(a[0]!, 'tinterval2'), items(a[1]!, 'tinterval2'), opt(a, 2, 'C', 0.95), opt(a, 3, 'pooled', 0) !== 0)),
  },
  propinterval: { min: 2, max: 3, help: 'propinterval(x, n, C = 0.95) → [low, high]', fn: (a) => ivList(propInterval(toReal(a[0]!, 'x'), toReal(a[1]!, 'n'), opt(a, 2, 'C', 0.95))) },
  propinterval2: {
    min: 4,
    max: 5,
    help: 'propinterval2(x1, n1, x2, n2, C = 0.95) → [low, high] for p1 − p2',
    fn: (a) => ivList(propInterval2(toReal(a[0]!, 'x1'), toReal(a[1]!, 'n1'), toReal(a[2]!, 'x2'), toReal(a[3]!, 'n2'), opt(a, 4, 'C', 0.95))),
  },
  // AC-195
  anova: {
    min: 2,
    max: 20,
    help: 'anova(list1, list2, …) one-way ANOVA → [F, df between, df within, p]',
    fn: (a) => {
      const r = anova(a.map((v, i) => items(v, `anova group ${i + 1}`)));
      return makeList([r.F, r.dfBetween, r.dfWithin, r.p]);
    },
  },
  linregttest: { min: 2, max: 3, help: 'linregttest(xs, ys, tail = 0) slope t-test → [t, df, p]', fn: (a) => testList(linRegTTest(items(a[0]!, 'linregttest'), items(a[1]!, 'linregttest'), tailArg(a, 2))) },
};

const REG_KINDS: Record<string, RegressionKind> = {
  linreg: 'linear',
  quadreg: 'quadratic',
  expreg: 'exponential',
  powreg: 'power',
  logreg: 'logarithmic',
  cubicreg: 'cubic',
  quartreg: 'quartic',
  logisticreg: 'logistic',
  sinreg: 'sinusoidal',
};

// Coefficients then r², as a list: linreg → [a, b, r²] for y = a·x + b.
function regressList(kind: RegressionKind, xs: MathValue, ys: MathValue, name: string, deg = false): MathList {
  const fit = regress(kind, realItems(xs, name), realItems(ys, name), { deg });
  const coefs = [fit.a, fit.b, fit.c, fit.d, fit.e].filter((v): v is number => v !== undefined);
  return makeList([...coefs, fit.r2]);
}

function listOrArgs(args: MathValue[], name: string): number[] {
  if (args.length === 1 && isList(args[0]!)) return realItems(args[0]!, name);
  return args.map((a) => toReal(a, name));
}

function nonEmpty(xs: number[], name: string): number[] {
  if (xs.length === 0) throw new MathError('Arguments', `${name} of an empty list`);
  return xs;
}

const stat = (name: string, pick: (s: ReturnType<typeof oneVarStats>) => number) => (args: MathValue[]) => {
  const v = pick(oneVarStats(nonEmpty(realItems(args[0]!, name), name)));
  if (Number.isNaN(v)) throw new MathError('Arguments', `${name} needs at least 2 values`);
  return v;
};

/**
 * Functions that take or give lists and matrices. `sum`, `prod` and `solve` here are the
 * list and matrix forms; the evaluator handles their expression forms (sum(k^2, k, 1, 10)).
 */

// --- finance (M-43, AC-248..250): optional P/Y, C/Y and begin (1) after the required arguments ---

function tvmOpts(a: MathValue[], from: number, name: string): TvmOptions {
  const o: TvmOptions = {};
  if (a.length > from) o.py = toReal(a[from]!, `${name} P/Y`);
  if (a.length > from + 1) o.cy = toReal(a[from + 1]!, `${name} C/Y`);
  if (a.length > from + 2) o.begin = toReal(a[from + 2]!, `${name} begin`) !== 0;
  return o;
}

const reals = (a: MathValue[], count: number, name: string) => a.slice(0, count).map((v) => toReal(v, name));

const FINANCE_FUNCTIONS: Readonly<Record<string, CollectionFunction>> = {
  tvmfv: { min: 4, max: 7, help: 'tvmfv(N, I%, PV, PMT, P/Y = 1, C/Y = P/Y, begin = 0) future value; money paid out is negative', fn: (a) => { const [n, i, pv, pmt] = reals(a, 4, 'tvmfv'); return tvmFv(n!, i!, pv!, pmt!, tvmOpts(a, 4, 'tvmfv')); } },
  tvmpv: { min: 4, max: 7, help: 'tvmpv(N, I%, PMT, FV, P/Y, C/Y, begin) present value', fn: (a) => { const [n, i, pmt, fv] = reals(a, 4, 'tvmpv'); return tvmPv(n!, i!, pmt!, fv!, tvmOpts(a, 4, 'tvmpv')); } },
  tvmpmt: { min: 4, max: 7, help: 'tvmpmt(N, I%, PV, FV, P/Y, C/Y, begin) payment: tvmpmt(300, 5, 250000, 0, 12) = −1461.48', fn: (a) => { const [n, i, pv, fv] = reals(a, 4, 'tvmpmt'); return tvmPmt(n!, i!, pv!, fv!, tvmOpts(a, 4, 'tvmpmt')); } },
  tvmn: { min: 4, max: 7, help: 'tvmn(I%, PV, PMT, FV, P/Y, C/Y, begin) number of payments', fn: (a) => { const [i, pv, pmt, fv] = reals(a, 4, 'tvmn'); return tvmN(i!, pv!, pmt!, fv!, tvmOpts(a, 4, 'tvmn')); } },
  tvmi: { min: 4, max: 7, help: 'tvmi(N, PV, PMT, FV, P/Y, C/Y, begin) yearly interest rate in %', fn: (a) => { const [n, pv, pmt, fv] = reals(a, 4, 'tvmi'); return tvmI(n!, pv!, pmt!, fv!, tvmOpts(a, 4, 'tvmi')); } },
  npv: { min: 3, max: 3, help: 'npv(rate%, cf0, [cf1, cf2, …]) net present value at a rate per period', fn: (a) => npv(toReal(a[0]!, 'npv rate'), toReal(a[1]!, 'npv cf0'), realItems(a[2]!, 'npv')) },
  irr: { min: 2, max: 2, help: 'irr(cf0, [cf1, cf2, …]) internal rate of return in % per period', fn: (a) => irr(toReal(a[0]!, 'irr cf0'), realItems(a[1]!, 'irr')) },
  bal: { min: 4, max: 7, help: 'bal(k, I%, PV, PMT, P/Y, C/Y, begin) loan balance after payment k', fn: (a) => { const [k, i, pv, pmt] = reals(a, 4, 'bal'); return balanceAfter(k!, i!, pv!, pmt!, tvmOpts(a, 4, 'bal')); } },
  sumint: { min: 5, max: 8, help: 'sumint(k1, k2, I%, PV, PMT, P/Y, C/Y, begin) interest in payments k1 to k2', fn: (a) => { const [k1, k2, i, pv, pmt] = reals(a, 5, 'sumint'); return sumInterest(k1!, k2!, i!, pv!, pmt!, tvmOpts(a, 5, 'sumint')); } },
  sumprn: { min: 5, max: 8, help: 'sumprn(k1, k2, I%, PV, PMT, P/Y, C/Y, begin) principal in payments k1 to k2', fn: (a) => { const [k1, k2, i, pv, pmt] = reals(a, 5, 'sumprn'); return sumPrincipal(k1!, k2!, i!, pv!, pmt!, tvmOpts(a, 5, 'sumprn')); } },
  eff: { min: 2, max: 2, help: 'eff(nominal%, C/Y) effective yearly rate in %', fn: (a) => effectiveRate(toReal(a[0]!, 'eff rate'), toReal(a[1]!, 'eff C/Y')) },
  nom: { min: 2, max: 2, help: 'nom(effective%, C/Y) nominal yearly rate in %', fn: (a) => nominalRate(toReal(a[0]!, 'nom rate'), toReal(a[1]!, 'nom C/Y')) },
};

export const COLLECTION_FUNCTIONS: Readonly<Record<string, CollectionFunction>> = {
  // Statistics (AC-101): the Lists tool's 1-var and 2-var results
  mean: { min: 1, max: 1, help: 'mean([1,2,3]) average', fn: stat('mean', (s) => s.mean) },
  median: { min: 1, max: 1, help: 'median(list)', fn: (a) => median(nonEmpty(realItems(a[0]!, 'median'), 'median')) },
  stdev: { min: 1, max: 1, help: 'stdev(list) sample standard deviation (n − 1)', fn: stat('stdev', (s) => s.sx) },
  stdevp: { min: 1, max: 1, help: 'stdevp(list) population standard deviation (n)', fn: stat('stdevp', (s) => s.sigmaX) },
  variance: { min: 1, max: 1, help: 'variance(list) sample variance', fn: stat('variance', (s) => s.sx * s.sx) },
  q1: { min: 1, max: 1, help: 'q1(list) first quartile (calculator method)', fn: stat('q1', (s) => s.q1) },
  q3: { min: 1, max: 1, help: 'q3(list) third quartile', fn: stat('q3', (s) => s.q3) },
  min: { min: 1, max: 100, help: 'min(list) or min(a, b, …)', fn: (a) => Math.min(...nonEmpty(listOrArgs(a, 'min'), 'min')) },
  max: { min: 1, max: 100, help: 'max(list) or max(a, b, …)', fn: (a) => Math.max(...nonEmpty(listOrArgs(a, 'max'), 'max')) },
  len: { min: 1, max: 1, help: 'len(list) number of items', fn: (a) => (isList(a[0]!) ? a[0].items.length : (() => { throw new MathError('Arguments', 'len needs a list'); })()) },
  sort: { min: 1, max: 1, help: 'sort(list) smallest first', fn: (a) => makeList(realItems(a[0]!, 'sort').sort((x, y) => x - y)) },
  cumsum: {
    min: 1,
    max: 1,
    help: 'cumsum(list) running totals',
    fn: (a) => {
      let t = 0;
      return makeList(realItems(a[0]!, 'cumsum').map((x) => (t += x)));
    },
  },
  seq: {
    min: 2,
    max: 3,
    help: 'seq(from, to, step = 1) list of numbers',
    fn: (a) => {
      const [from, to, step] = [toReal(a[0]!, 'seq'), toReal(a[1]!, 'seq'), a.length > 2 ? toReal(a[2]!, 'seq') : 1];
      if (step === 0 || !Number.isFinite(step)) throw new MathError('Arguments', 'seq step cannot be 0');
      const n = Math.floor((to - from) / step + 1e-9) + 1;
      if (n > LIST_MAX_ITEMS) throw new MathError('Arguments', `A list holds at most ${LIST_MAX_ITEMS} items`);
      return makeList(n <= 0 ? [] : Array.from({ length: n }, (_, i) => from + i * step));
    },
  },
  corr: {
    min: 2,
    max: 2,
    help: 'corr(xs, ys) correlation r',
    fn: (a) => {
      const xs = realItems(a[0]!, 'corr');
      const ys = realItems(a[1]!, 'corr');
      checkPairs(xs, ys);
      const r = twoVarStats(xs, ys).r;
      if (Number.isNaN(r)) throw new MathError('Domain', 'corr is undefined when a list is constant');
      return r;
    },
  },
  // Regressions: coefficients then r²
  linreg: { min: 2, max: 2, help: 'linreg(xs, ys) → [a, b, r²] for y = a·x + b', fn: (a) => regressList(REG_KINDS['linreg']!, a[0]!, a[1]!, 'linreg') },
  quadreg: { min: 2, max: 2, help: 'quadreg(xs, ys) → [a, b, c, r²] for y = a·x² + b·x + c', fn: (a) => regressList(REG_KINDS['quadreg']!, a[0]!, a[1]!, 'quadreg') },
  expreg: { min: 2, max: 2, help: 'expreg(xs, ys) → [a, b, r²] for y = a·b^x', fn: (a) => regressList(REG_KINDS['expreg']!, a[0]!, a[1]!, 'expreg') },
  powreg: { min: 2, max: 2, help: 'powreg(xs, ys) → [a, b, r²] for y = a·x^b', fn: (a) => regressList(REG_KINDS['powreg']!, a[0]!, a[1]!, 'powreg') },
  logreg: { min: 2, max: 2, help: 'logreg(xs, ys) → [a, b, r²] for y = a + b·ln x', fn: (a) => regressList(REG_KINDS['logreg']!, a[0]!, a[1]!, 'logreg') },
  cubicreg: { min: 2, max: 2, help: 'cubicreg(xs, ys) → [a, b, c, d, r²] for y = a·x³ + b·x² + c·x + d', fn: (a) => regressList('cubic', a[0]!, a[1]!, 'cubicreg') },
  quartreg: { min: 2, max: 2, help: 'quartreg(xs, ys) → [a, b, c, d, e, r²] for y = a·x⁴ + … + e', fn: (a) => regressList('quartic', a[0]!, a[1]!, 'quartreg') },
  logisticreg: { min: 2, max: 2, help: 'logisticreg(xs, ys) → [a, b, c, r²] for y = c/(1 + a·e^(−b·x))', fn: (a) => regressList('logistic', a[0]!, a[1]!, 'logisticreg') },
  sinreg: { min: 2, max: 2, help: 'sinreg(xs, ys) → [a, b, c, d, r²] for y = a·sin(b·x + c) + d (angle mode applies)', fn: (a, env) => regressList('sinusoidal', a[0]!, a[1]!, 'sinreg', env?.deg === true) },
  ...STATS2_FUNCTIONS,
  ...FINANCE_FUNCTIONS,
  regress: {
    min: 2,
    max: 3,
    help: 'regress(xs, ys, degree = 1) → linear (1) or quadratic (2) coefficients then r²',
    fn: (a) => {
      const d = a.length > 2 ? toReal(a[2]!, 'regress degree') : 1;
      if (d !== 1 && d !== 2) throw new MathError('Arguments', 'regress degree is 1 or 2; use expreg, powreg or logreg for the others');
      return regressList(d === 1 ? 'linear' : 'quadratic', a[0]!, a[1]!, 'regress');
    },
  },
  // Polynomials (AC-103)
  roots: { min: 1, max: 1, help: 'roots([1, 0, -1]) roots of x² − 1, highest power first, complex ones too', fn: (a) => makeList(polyRoots(realItems(a[0]!, 'roots')) as MathScalar[]) },
  // Matrices (AC-102)
  det: { min: 1, max: 1, help: 'det(M) determinant', fn: (a) => det(asMatrix(a[0]!, 'det')) },
  inv: { min: 1, max: 1, help: 'inv(M) inverse', fn: (a) => makeMatrix(inverse(asMatrix(a[0]!, 'inv'))) },
  transpose: { min: 1, max: 1, help: 'transpose(M)', fn: (a) => makeMatrix(transpose(asMatrix(a[0]!, 'transpose'))) },
  rref: { min: 1, max: 1, help: 'rref(M) reduced row echelon form', fn: (a) => makeMatrix(rref(asMatrix(a[0]!, 'rref'))) },
  identity: {
    min: 1,
    max: 1,
    help: 'identity(n) n × n identity matrix',
    fn: (a) => {
      const n = toReal(a[0]!, 'identity');
      if (!Number.isInteger(n) || n < 1 || n > 10) throw new MathError('Arguments', 'identity(n) needs n from 1 to 10');
      return makeMatrix(identity(n));
    },
  },
  dim: {
    min: 1,
    max: 1,
    help: 'dim(M) → [rows, columns]; dim(list) → [length]',
    fn: (a) => {
      const v = a[0]!;
      if (isMatrix(v)) return makeList([v.rows.length, v.rows[0]!.length]);
      if (isList(v)) return makeList([v.items.length]);
      throw new MathError('Arguments', 'dim needs a list or a matrix');
    },
  },
  linsolve: { min: 2, max: 2, help: 'linsolve(A, b) → x with A·x = b', fn: (a) => makeList(solveLinear(asMatrix(a[0]!, 'linsolve'), realItems(a[1]!, 'linsolve'))) },
  dot: {
    min: 2,
    max: 2,
    help: 'dot(u, v) dot product of two lists',
    fn: (a) => {
      const u = realItems(a[0]!, 'dot');
      const v = realItems(a[1]!, 'dot');
      if (u.length !== v.length) throw new MathError('Arguments', 'dot needs lists of the same length');
      return fsum(u.map((x, i) => x * v[i]!));
    },
  },
  cross: {
    min: 2,
    max: 2,
    help: 'cross(u, v) cross product of two 3-item lists',
    fn: (a) => {
      const u = realItems(a[0]!, 'cross');
      const v = realItems(a[1]!, 'cross');
      if (u.length !== 3 || v.length !== 3) throw new MathError('Arguments', 'cross needs two lists of 3 numbers');
      return makeList([u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!]);
    },
  },
  norm: { min: 1, max: 1, help: 'norm(list) length of a vector', fn: (a) => Math.hypot(...realItems(a[0]!, 'norm')) },
};

/** The list and matrix forms of sum and prod, used when called with one argument. */
export function sumList(v: MathValue): MathScalar {
  if (!isList(v)) throw new MathError('Arguments', 'sum needs a list, or sum(expression, k, from, to)');
  return v.items.reduce<MathScalar>((t, x) => add(t, x), 0);
}

export function prodList(v: MathValue): MathScalar {
  if (!isList(v)) throw new MathError('Arguments', 'prod needs a list, or prod(expression, k, from, to)');
  return v.items.reduce<MathScalar>((t, x) => mul(t, x), 1);
}
