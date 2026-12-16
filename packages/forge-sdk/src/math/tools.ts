// packages/forge-sdk/src/math/tools.ts
// The scientific-mode Tools panel (M-30) as plain functions from typed text to result rows,
// so the web page and the phone screen show the same answers and only render them.
// Every run returns { ok: true, rows } or { ok: false, error } and never throws.

import { derivativeAt, integrate, productRange, sumRange } from './calculus';
import { compileFunction, type CompiledFn } from './compile';
import { MathError, mathErrorLabel, toErrorInfo } from './errors';
import { evaluateMath, formatFor, type MathSession } from './evaluate';
import { formatReal } from './format';
import { det, inverse, matAdd, matMul, matScale, matSub, rref, solveLinear, transpose, type Matrix } from './matrix';
import { formatFactors, formatFraction, MAX_FACTOR, primeFactors, toBase, toFraction } from './numtools';
import { REGRESSION_COEFS, REGRESSION_FORMS, regress, type Regression, type RegressionKind } from './regress';
import { polyRoots, solveFromGuess, solveInRange } from './solve';
import { oneVarStats, parseList, twoVarStats } from './stats';
import {
  anova,
  boxPlot,
  chi2GoodnessOfFit,
  chi2Independence,
  histogramBins,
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
import type { GraphStatPlot } from './graphState';
import { toReal } from './values';
import { compileOdeRhs } from './graph2';
import { odeTable } from './ode';
import { amortize, irr, npv, solveTvm, type AmortRow, type TvmField, type TvmOptions } from './finance';

export interface ToolRow {
  label: string;
  value: string;
}

export type ToolResult<T = never> = { ok: true; rows: ToolRow[]; data?: T } | { ok: false; error: string };

function run<T = never>(fn: () => { rows: ToolRow[]; data?: T }): ToolResult<T> {
  try {
    const r = fn();
    return r.data === undefined ? { ok: true, rows: r.rows } : { ok: true, rows: r.rows, data: r.data };
  } catch (e) {
    if (!(e instanceof MathError)) return { ok: false, error: 'Could not work that out' };
    const info = toErrorInfo(e);
    return { ok: false, error: `${mathErrorLabel(info.kind)}: ${info.message}` };
  }
}

const fmt = (v: number) => formatReal(v);

/** A number typed in a tool field: any expression, real only. */
export function toolNumber(text: string, session: MathSession, name: string): number {
  if (text.trim() === '') throw new MathError('Syntax', `${name} is empty`);
  const r = evaluateMath(text, { session });
  if (!r.ok) throw new MathError(r.error.kind, `${name}: ${r.error.message}`);
  return toReal(r.value, name);
}

function toolFunction(text: string, variable: string, session: MathSession): CompiledFn {
  if (text.trim() === '') throw new MathError('Syntax', 'Type an expression first');
  const r = compileFunction(text, { variable, session });
  if (!r.ok) throw new MathError(r.error.kind, r.error.message);
  return r.value;
}

// --- units (M-38, AC-190) ---

/**
 * value `from` to `to`, e.g. ("60", "mph", "km/h"): the answer and the line it came from,
 * which the page can put in the input. Unit fields take any unit expression ("m/s^2").
 */
export function runUnitConvert(valueText: string, from: string, to: string, session: MathSession): ToolResult<{ line: string }> {
  return run(() => {
    if (valueText.trim() === '') throw new MathError('Syntax', 'Value is empty');
    if (from.trim() === '' || to.trim() === '') throw new MathError('Syntax', 'Pick both units');
    const value = toolNumber(valueText, session, 'Value');
    const line = `${formatReal(value)} ${from.trim()} to ${to.trim()}`;
    const r = evaluateMath(line, { session });
    if (!r.ok) throw new MathError(r.error.kind, r.error.message);
    return { rows: [{ label: 'Result', value: formatFor(session, r.value) }, { label: 'Line', value: line }], data: { line } };
  });
}

// --- lists and statistics (AC-101) ---

export function runOneVar(xText: string, session: MathSession): ToolResult {
  return run(() => {
    const s = oneVarStats(parseList(xText, session));
    return {
      rows: [
        { label: 'n', value: String(s.n) },
        { label: 'mean x̄', value: fmt(s.mean) },
        { label: 'Σx', value: fmt(s.sum) },
        { label: 'Σx²', value: fmt(s.sumSq) },
        { label: 'sx (sample)', value: Number.isNaN(s.sx) ? '—' : fmt(s.sx) },
        { label: 'σx (population)', value: fmt(s.sigmaX) },
        { label: 'min', value: fmt(s.min) },
        { label: 'Q1', value: fmt(s.q1) },
        { label: 'median', value: fmt(s.median) },
        { label: 'Q3', value: fmt(s.q3) },
        { label: 'max', value: fmt(s.max) },
      ],
    };
  });
}

export function runTwoVar(xText: string, yText: string, session: MathSession): ToolResult {
  return run(() => {
    const t = twoVarStats(parseList(xText, session), parseList(yText, session));
    return {
      rows: [
        { label: 'n', value: String(t.n) },
        { label: 'x̄', value: fmt(t.meanX) },
        { label: 'ȳ', value: fmt(t.meanY) },
        { label: 'Σxy', value: fmt(t.sumXY) },
        { label: 'sx', value: Number.isNaN(t.sx) ? '—' : fmt(t.sx) },
        { label: 'sy', value: Number.isNaN(t.sy) ? '—' : fmt(t.sy) },
        { label: 'r', value: Number.isNaN(t.r) ? '—' : fmt(t.r) },
      ],
    };
  });
}

export interface FitData {
  fit: Regression;
  xs: number[];
  ys: number[];
}

export function runRegression(kind: RegressionKind, xText: string, yText: string, session: MathSession): ToolResult<FitData> {
  return run(() => {
    const xs = parseList(xText, session);
    const ys = parseList(yText, session);
    const fit = regress(kind, xs, ys, { deg: session.angle === 'deg' });
    const rows: ToolRow[] = [{ label: 'form', value: REGRESSION_FORMS[kind] }];
    for (const name of REGRESSION_COEFS[kind]) rows.push({ label: name, value: fmt(fit[name as 'a' | 'b' | 'c' | 'd' | 'e']!) });
    rows.push({ label: 'r²', value: fmt(fit.r2) });
    if (fit.r !== undefined && !Number.isNaN(fit.r)) rows.push({ label: 'r', value: fmt(fit.r) });
    rows.push({ label: 'y =', value: fit.expression });
    return { rows, data: { fit, xs, ys } };
  });
}

// --- matrices (AC-102) ---

export type MatrixOp = 'add' | 'sub' | 'mul' | 'scale' | 'transpose' | 'det' | 'inverse' | 'rref' | 'solve';

export const MATRIX_OPS: ReadonlyArray<{ op: MatrixOp; label: string }> = [
  { op: 'add', label: 'A + B' },
  { op: 'sub', label: 'A − B' },
  { op: 'mul', label: 'A × B' },
  { op: 'scale', label: 'k × A' },
  { op: 'transpose', label: 'Aᵀ' },
  { op: 'det', label: 'det A' },
  { op: 'inverse', label: 'A⁻¹' },
  { op: 'rref', label: 'rref A' },
  { op: 'solve', label: 'Solve Ax = b' },
];

/** A grid of typed cells as numbers; each cell may be an expression. */
export function parseMatrixCells(cells: readonly (readonly string[])[], session: MathSession, name: string): Matrix {
  return cells.map((row, i) => row.map((cell, j) => toolNumber(cell === '' ? '0' : cell, session, `${name}[${i + 1},${j + 1}]`)));
}

export interface MatrixAnswer {
  matrix?: Matrix;
  scalar?: number;
  vector?: number[];
}

export function runMatrixOp(
  op: MatrixOp,
  aCells: readonly (readonly string[])[],
  bCells: readonly (readonly string[])[],
  kText: string,
  session: MathSession,
): ToolResult<MatrixAnswer> {
  return run<MatrixAnswer>(() => {
    const A = parseMatrixCells(aCells, session, 'A');
    const B = () => parseMatrixCells(bCells, session, 'B');
    const matrix = (m: Matrix): { rows: ToolRow[]; data: MatrixAnswer } => ({ rows: m.map((r, i) => ({ label: `row ${i + 1}`, value: r.map(fmt).join('   ') })), data: { matrix: m } });
    switch (op) {
      case 'add':
        return matrix(matAdd(A, B()));
      case 'sub':
        return matrix(matSub(A, B()));
      case 'mul':
        return matrix(matMul(A, B()));
      case 'scale':
        return matrix(matScale(A, toolNumber(kText, session, 'k')));
      case 'transpose':
        return matrix(transpose(A));
      case 'inverse':
        return matrix(inverse(A));
      case 'rref':
        return matrix(rref(A));
      case 'det': {
        const d = det(A);
        return { rows: [{ label: 'det A', value: fmt(d) }], data: { scalar: d } };
      }
      case 'solve': {
        // b is B's first column.
        const b = B().map((r) => r[0]!);
        const x = solveLinear(A, b);
        return { rows: x.map((v, i) => ({ label: `x${i + 1}`, value: fmt(v) })), data: { vector: x } };
      }
    }
  });
}

// --- solver (AC-103) ---

/** f(x) = 0 near a guess, or every root between lo and hi when both are given. */
export function runSolve(exprText: string, guessText: string, loText: string, hiText: string, session: MathSession): ToolResult {
  return run(() => {
    // "lhs = rhs" is solved as lhs − (rhs).
    const parts = exprText.split('=');
    if (parts.length > 2) throw new MathError('Syntax', 'Use at most one =');
    const text = parts.length === 2 ? `(${parts[0]}) - (${parts[1]})` : exprText;
    const f = toolFunction(text, 'x', session);
    if (loText.trim() !== '' || hiText.trim() !== '') {
      const roots = solveInRange(f, toolNumber(loText, session, 'From'), toolNumber(hiText, session, 'To'));
      if (roots.length === 0) return { rows: [{ label: 'x', value: 'No solution in that range' }] };
      return { rows: roots.map((x, i) => ({ label: roots.length === 1 ? 'x' : `x${i + 1}`, value: fmt(x) })) };
    }
    const guess = guessText.trim() === '' ? 0 : toolNumber(guessText, session, 'Guess');
    return { rows: [{ label: 'x', value: fmt(solveFromGuess(f, guess)) }] };
  });
}

/** Roots of a polynomial from its coefficients, highest power first: "1, 0, -1" is x² − 1. */
export function runPolyRoots(coefText: string, session: MathSession): ToolResult {
  return run(() => {
    const roots = polyRoots(parseList(coefText, session));
    const show = { ...session, complexForm: session.complexForm ?? 'rect' };
    return { rows: roots.map((r, i) => ({ label: `x${i + 1}`, value: formatFor(show, r) })) };
  });
}

// --- calculus (AC-104) ---

export type CalculusOp = 'derivative' | 'integral' | 'sum' | 'product';

export function runCalculus(op: CalculusOp, exprText: string, aText: string, bText: string, session: MathSession): ToolResult {
  return run(() => {
    const variable = op === 'sum' || op === 'product' ? 'k' : 'x';
    const f = toolFunction(exprText, variable, session);
    switch (op) {
      case 'derivative': {
        const x = toolNumber(aText, session, 'x');
        return { rows: [{ label: `f′(${fmt(x)})`, value: fmt(derivativeAt(f, x)) }] };
      }
      case 'integral': {
        const a = toolNumber(aText, session, 'From');
        const b = toolNumber(bText, session, 'To');
        return { rows: [{ label: `∫ from ${fmt(a)} to ${fmt(b)}`, value: fmt(integrate(f, a, b)) }] };
      }
      case 'sum':
      case 'product': {
        const a = toolNumber(aText, session, 'From');
        const b = toolNumber(bText, session, 'To');
        const v = op === 'sum' ? sumRange(f, a, b) : productRange(f, a, b);
        return { rows: [{ label: `${op === 'sum' ? 'Σ' : 'Π'} k = ${fmt(a)} to ${fmt(b)}`, value: fmt(v) }] };
      }
    }
  });
}

// --- differential equations (M-41, AC-239) ---

export interface OdeData {
  xs: number[];
  ys: number[];
  /** The graph entry that draws this: "y' = f; (x0, y0)". */
  entry: string;
}

/** Most table rows the ODE tool gives. */
export const ODE_TOOL_MAX_ROWS = 200;

/**
 * y' = f(x, y), y(x0) = y0: y at `rows` even steps from x0 to x1, each by adaptive RK45, and
 * the slope-field entry to send to the graph.
 */
export function runOde(fText: string, x0Text: string, y0Text: string, x1Text: string, rowsText: string, session: MathSession): ToolResult<OdeData> {
  return run(() => {
    const ftext = fText.trim().replace(/^(?:y'|y′|dy\s*\/\s*dx)\s*=/, '').trim();
    if (ftext === '') throw new MathError('Syntax', "Type f(x, y) for y' = f(x, y)");
    const F = compileOdeRhs(ftext, session);
    const x0 = toolNumber(x0Text, session, 'x0');
    const y0 = toolNumber(y0Text, session, 'y0');
    const x1 = toolNumber(x1Text, session, 'x1');
    const rows = rowsText.trim() === '' ? 10 : toolNumber(rowsText, session, 'Steps');
    if (!Number.isInteger(rows) || rows < 1 || rows > ODE_TOOL_MAX_ROWS) throw new MathError('Arguments', `Steps must be a whole number from 1 to ${ODE_TOOL_MAX_ROWS}`);
    if (x1 === x0) throw new MathError('Arguments', 'x1 must differ from x0');
    const t = odeTable((x, y) => [F(x, y[0]!)], x0, [y0], x1, rows);
    const ys = t.y.map((v) => v[0]!);
    return {
      rows: t.t.map((x, i) => ({ label: `y(${fmt(x)})`, value: fmt(ys[i]!) })),
      data: { xs: t.t, ys, entry: `y' = ${ftext}; (${fmt(x0)}, ${fmt(y0)})` },
    };
  });
}

// --- finance (M-43, AC-251) ---

export const TVM_FIELDS: ReadonlyArray<{ field: TvmField; label: string }> = [
  { field: 'n', label: 'N' },
  { field: 'i', label: 'I%' },
  { field: 'pv', label: 'PV' },
  { field: 'pmt', label: 'PMT' },
  { field: 'fv', label: 'FV' },
];

function tvmOptions(py: string, cy: string, begin: boolean, session: MathSession): TvmOptions {
  const o: TvmOptions = { begin };
  if (py.trim() !== '') o.py = toolNumber(py, session, 'P/Y');
  if (cy.trim() !== '') o.cy = toolNumber(cy, session, 'C/Y');
  return o;
}

/**
 * Time value of money: leave one of N, I%, PV, PMT, FV blank and it is solved. Rows give all
 * five; data names the solved field so the form can fill it in.
 */
export function runTvm(
  values: Readonly<Record<TvmField, string>>,
  py: string,
  cy: string,
  begin: boolean,
  session: MathSession,
): ToolResult<{ field: TvmField; value: number }> {
  return run(() => {
    const known = Object.fromEntries(
      TVM_FIELDS.map(({ field, label }) => [field, values[field].trim() === '' ? null : toolNumber(values[field], session, label)]),
    ) as Record<TvmField, number | null>;
    const { field, value } = solveTvm(known, tvmOptions(py, cy, begin, session));
    const all = { ...known, [field]: value } as Record<TvmField, number>;
    return {
      rows: TVM_FIELDS.map(({ field: f, label }) => ({ label: f === field ? `${label} (solved)` : label, value: fmt(all[f]) })),
      data: { field, value },
    };
  });
}

/** NPV at a rate per period (when given) and the IRR of cf0 then the list of flows. */
export function runCashFlow(rateText: string, cf0Text: string, flowsText: string, session: MathSession): ToolResult {
  return run(() => {
    const cf0 = toolNumber(cf0Text, session, 'CF0');
    const flows = parseList(flowsText, session);
    if (flows.length === 0) throw new MathError('Syntax', 'Type the later cash flows, such as 3000, 4200, 6800');
    const rows: ToolRow[] = [];
    if (rateText.trim() !== '') rows.push({ label: 'NPV', value: fmt(npv(toolNumber(rateText, session, 'Rate'), cf0, flows)) });
    try {
      rows.push({ label: 'IRR %', value: fmt(irr(cf0, flows)) });
    } catch (e) {
      if (!(e instanceof MathError) || rows.length === 0) throw e;
      rows.push({ label: 'IRR %', value: e.message });
    }
    return { rows };
  });
}

export interface AmortData {
  rows: AmortRow[];
}

/** An amortization table for payments from..to, with the totals as rows. */
export function runAmortization(
  iText: string,
  pvText: string,
  pmtText: string,
  fromText: string,
  toText: string,
  py: string,
  cy: string,
  begin: boolean,
  session: MathSession,
): ToolResult<AmortData> {
  return run(() => {
    const table = amortize(
      toolNumber(iText, session, 'I%'),
      toolNumber(pvText, session, 'PV'),
      toolNumber(pmtText, session, 'PMT'),
      fromText.trim() === '' ? 1 : toolNumber(fromText, session, 'From'),
      toolNumber(toText, session, 'To'),
      tvmOptions(py, cy, begin, session),
    );
    const sumI = table.reduce((t, r) => t + r.interest, 0);
    const sumP = table.reduce((t, r) => t + r.principal, 0);
    return {
      rows: [
        { label: 'Σ interest', value: fmt(sumI) },
        { label: 'Σ principal', value: fmt(sumP) },
        { label: `Balance after ${table[table.length - 1]!.k}`, value: fmt(table[table.length - 1]!.balance) },
      ],
      data: { rows: table },
    };
  });
}

// --- number tools (AC-106) ---

/** Fraction, bases and prime factors of one number. */
export function runNumberFacts(text: string, session: MathSession): ToolResult {
  return run(() => {
    const x = toolNumber(text, session, 'Number');
    const rows: ToolRow[] = [{ label: 'decimal', value: fmt(x) }];
    const fr = toFraction(x);
    rows.push({ label: 'fraction', value: fr ? formatFraction(fr) : 'none with a denominator up to 100000' });
    if (Number.isInteger(x) && Math.abs(x) <= MAX_FACTOR) {
      rows.push({ label: 'binary', value: toBase(x, 2)! });
      rows.push({ label: 'octal', value: toBase(x, 8)! });
      rows.push({ label: 'hex', value: toBase(x, 16)! });
      const f = x >= 2 ? primeFactors(x) : null;
      if (f) rows.push({ label: 'prime factors', value: f.length === 1 ? `${x} is prime` : formatFactors(f) });
    }
    return { rows };
  });
}

// --- statistics 2 (M-39, AC-197): tests, intervals, ANOVA, describe, histogram, box plot ---

export type StatsToolId =
  | 'describe'
  | 'ztest'
  | 'ttest'
  | 'ttest2'
  | 'pairedt'
  | 'propz'
  | 'propz2'
  | 'chi2gof'
  | 'chi2ind'
  | 'anova'
  | 'linregt'
  | 'zint'
  | 'tint'
  | 'tint2'
  | 'propint'
  | 'propint2'
  | 'histogram'
  | 'boxplot';

/**
 * One input of a Stats tool. list: values separated by commas; rows: one list per line (or
 * separated by |), for ANOVA groups and χ² tables; choice: one of `options`.
 */
export interface StatsField {
  key: string;
  label: string;
  type: 'list' | 'number' | 'rows' | 'choice';
  /** Starting text (or option value). */
  initial: string;
  options?: ReadonlyArray<{ value: string; label: string }>;
}

export interface StatsTool {
  id: StatsToolId;
  label: string;
  group: 'Describe' | 'Tests' | 'Intervals' | 'Plots';
  fields: readonly StatsField[];
}

const TAIL: StatsField = {
  key: 'tail',
  label: 'Alternative',
  type: 'choice',
  initial: '0',
  options: [
    { value: '0', label: '≠' },
    { value: '-1', label: '<' },
    { value: '1', label: '>' },
  ],
};
const ALPHA: StatsField = { key: 'alpha', label: 'α', type: 'number', initial: '0.05' };
const LEVEL: StatsField = { key: 'c', label: 'Level C', type: 'number', initial: '0.95' };
const POOLED: StatsField = {
  key: 'pooled',
  label: 'Variances',
  type: 'choice',
  initial: '0',
  options: [
    { value: '0', label: 'Welch' },
    { value: '1', label: 'Pooled' },
  ],
};
const list = (key: string, label: string): StatsField => ({ key, label, type: 'list', initial: '' });
const number = (key: string, label: string, initial = ''): StatsField => ({ key, label, type: 'number', initial });

export const STATS_TOOLS: readonly StatsTool[] = [
  { id: 'describe', label: 'Describe a list', group: 'Describe', fields: [list('x', 'List'), list('w', 'Weights (optional)')] },
  { id: 'ztest', label: 'z-test', group: 'Tests', fields: [list('x', 'List'), number('mu0', 'μ0'), number('sigma', 'σ'), TAIL, ALPHA] },
  { id: 'ttest', label: 't-test', group: 'Tests', fields: [list('x', 'List'), number('mu0', 'μ0'), TAIL, ALPHA] },
  { id: 'ttest2', label: '2-sample t-test', group: 'Tests', fields: [list('x', 'List 1'), list('y', 'List 2'), TAIL, POOLED, ALPHA] },
  { id: 'pairedt', label: 'Paired t-test', group: 'Tests', fields: [list('x', 'Before'), list('y', 'After'), TAIL, ALPHA] },
  { id: 'propz', label: '1-prop z-test', group: 'Tests', fields: [number('x', 'Successes x'), number('n', 'Trials n'), number('p0', 'p0'), TAIL, ALPHA] },
  {
    id: 'propz2',
    label: '2-prop z-test',
    group: 'Tests',
    fields: [number('x1', 'x1'), number('n1', 'n1'), number('x2', 'x2'), number('n2', 'n2'), TAIL, ALPHA],
  },
  { id: 'chi2gof', label: 'χ² goodness of fit', group: 'Tests', fields: [list('obs', 'Observed'), list('exp', 'Expected (counts or proportions)'), ALPHA] },
  { id: 'chi2ind', label: 'χ² independence', group: 'Tests', fields: [{ key: 'table', label: 'Table (one row per line)', type: 'rows', initial: '' }, ALPHA] },
  { id: 'anova', label: 'One-way ANOVA', group: 'Tests', fields: [{ key: 'groups', label: 'Groups (one per line)', type: 'rows', initial: '' }, ALPHA] },
  { id: 'linregt', label: 'Slope t-test', group: 'Tests', fields: [list('x', 'X list'), list('y', 'Y list'), TAIL, ALPHA] },
  { id: 'zint', label: 'z-interval', group: 'Intervals', fields: [list('x', 'List'), number('sigma', 'σ'), LEVEL] },
  { id: 'tint', label: 't-interval', group: 'Intervals', fields: [list('x', 'List'), LEVEL] },
  { id: 'tint2', label: '2-sample t-interval', group: 'Intervals', fields: [list('x', 'List 1'), list('y', 'List 2'), POOLED, LEVEL] },
  { id: 'propint', label: '1-prop interval', group: 'Intervals', fields: [number('x', 'Successes x'), number('n', 'Trials n'), LEVEL] },
  { id: 'propint2', label: '2-prop interval', group: 'Intervals', fields: [number('x1', 'x1'), number('n1', 'n1'), number('x2', 'x2'), number('n2', 'n2'), LEVEL] },
  { id: 'histogram', label: 'Histogram', group: 'Plots', fields: [list('x', 'List'), number('width', 'Bin width (optional)'), number('start', 'First bin starts at (optional)')] },
  { id: 'boxplot', label: 'Box plot', group: 'Plots', fields: [list('x', 'List')] },
];

export interface StatsData {
  /** Set by the plot tools: hand it to sendStatPlotToGraph. */
  plot?: GraphStatPlot;
}

const pText = (p: number) => (p < 1e-4 ? p.toExponential(3).replace('e', '×10^') : fmt(p));

function parseRows(text: string, session: MathSession, name: string): number[][] {
  const lines = text
    .split(/[\n|]/)
    .map((t) => t.trim())
    .filter((t) => t !== '');
  if (lines.length === 0) throw new MathError('Syntax', `${name} is empty`);
  return lines.map((line, i) => {
    try {
      return parseList(line.replace(/^\[|\]$/g, ''), session);
    } catch (e) {
      throw new MathError(e instanceof MathError ? e.kind : 'Syntax', `${name} line ${i + 1}: ${e instanceof Error ? e.message : ''}`);
    }
  });
}

function testRows(r: TestResult, alpha: number): ToolRow[] {
  const rows: ToolRow[] = [{ label: 'test', value: r.name }, { label: r.statName, value: fmt(r.stat) }];
  if (r.df !== undefined) rows.push({ label: 'df', value: fmt(r.df) });
  if (r.df2 !== undefined) rows.push({ label: 'df 2', value: fmt(r.df2) });
  rows.push({ label: 'p', value: pText(r.p) });
  for (const e of r.extra) rows.push({ label: e.label, value: fmt(e.value) });
  rows.push(decision(r.p, alpha));
  return rows;
}

function decision(p: number, alpha: number): ToolRow {
  return { label: `at α = ${fmt(alpha)}`, value: p < alpha ? 'Reject H₀' : 'Do not reject H₀' };
}

function intervalRows(r: Interval, c: number): ToolRow[] {
  const rows: ToolRow[] = [
    { label: 'interval', value: r.name },
    { label: `${fmt(c * 100)}% CI`, value: `(${fmt(r.lo)}, ${fmt(r.hi)})` },
    { label: 'estimate', value: fmt(r.estimate) },
    { label: 'margin of error', value: fmt(r.margin) },
  ];
  if (r.df !== undefined) rows.push({ label: 'df', value: fmt(r.df) });
  return rows;
}

/** Run one Stats tool on the typed field values (keys as in STATS_TOOLS). */
export function runStatsTool(id: StatsToolId, values: Readonly<Record<string, string>>, session: MathSession): ToolResult<StatsData> {
  return run<StatsData>(() => {
    const text = (k: string) => values[k] ?? '';
    const L = (k: string, name: string) => {
      const xs = parseList(text(k), session);
      if (xs.length === 0) throw new MathError('Syntax', `${name} is empty`);
      return xs;
    };
    const N = (k: string, name: string) => toolNumber(text(k), session, name);
    const optional = (k: string, name: string) => (text(k).trim() === '' ? undefined : N(k, name));
    const tail = () => tailOf(Number(text('tail') || '0'));
    const alpha = () => {
      const a = optional('alpha', 'α') ?? 0.05;
      if (!(a > 0 && a < 1)) throw new MathError('Domain', 'α is between 0 and 1, e.g. 0.05');
      return a;
    };
    const c = () => optional('c', 'Level C') ?? 0.95;
    const pooled = () => text('pooled') === '1';
    switch (id) {
      case 'describe': {
        const xs = L('x', 'List');
        const s = oneVarStats(xs);
        const m = modes(xs);
        const rows: ToolRow[] = [
          { label: 'n', value: String(s.n) },
          { label: 'mean', value: fmt(s.mean) },
          { label: 'median', value: fmt(s.median) },
          { label: 'mode', value: m.length > 5 ? `${m.slice(0, 5).map(fmt).join(', ')} …` : m.map(fmt).join(', ') },
          { label: 'sx', value: Number.isNaN(s.sx) ? '—' : fmt(s.sx) },
          { label: 'IQR', value: fmt(s.q3 - s.q1) },
          { label: '10th percentile', value: fmt(percentile(xs, 10)) },
          { label: '90th percentile', value: fmt(percentile(xs, 90)) },
          { label: 'skewness', value: xs.length >= 3 && s.sigmaX > 0 ? fmt(skewness(xs)) : '—' },
          { label: 'kurtosis (excess)', value: xs.length >= 4 && s.sigmaX > 0 ? fmt(kurtosis(xs)) : '—' },
        ];
        if (text('w').trim() !== '') rows.push({ label: 'weighted mean', value: fmt(weightedMean(xs, L('w', 'Weights'))) });
        return { rows };
      }
      case 'ztest':
        return { rows: testRows(zTest(L('x', 'List'), N('mu0', 'μ0'), N('sigma', 'σ'), tail()), alpha()) };
      case 'ttest':
        return { rows: testRows(tTest(L('x', 'List'), N('mu0', 'μ0'), tail()), alpha()) };
      case 'ttest2':
        return { rows: testRows(tTest2(L('x', 'List 1'), L('y', 'List 2'), tail(), pooled()), alpha()) };
      case 'pairedt':
        return { rows: testRows(pairedTTest(L('x', 'Before'), L('y', 'After'), tail()), alpha()) };
      case 'propz':
        return { rows: testRows(propZTest(N('x', 'x'), N('n', 'n'), N('p0', 'p0'), tail()), alpha()) };
      case 'propz2':
        return { rows: testRows(propZTest2(N('x1', 'x1'), N('n1', 'n1'), N('x2', 'x2'), N('n2', 'n2'), tail()), alpha()) };
      case 'chi2gof':
        return { rows: testRows(chi2GoodnessOfFit(L('obs', 'Observed'), L('exp', 'Expected')), alpha()) };
      case 'chi2ind': {
        const t = parseRows(text('table'), session, 'Table');
        if (t.some((r) => r.length !== t[0]!.length)) throw new MathError('Arguments', 'Every row of the table needs the same number of counts');
        return { rows: testRows(chi2Independence(t), alpha()) };
      }
      case 'anova': {
        const r = anova(parseRows(text('groups'), session, 'Groups'));
        return {
          rows: [
            { label: 'F', value: fmt(r.F) },
            { label: 'df between', value: fmt(r.dfBetween) },
            { label: 'df within', value: fmt(r.dfWithin) },
            { label: 'p', value: pText(r.p) },
            { label: 'SS between', value: fmt(r.ssBetween) },
            { label: 'SS within', value: fmt(r.ssWithin) },
            { label: 'MS between', value: fmt(r.msBetween) },
            { label: 'MS within', value: fmt(r.msWithin) },
            decision(r.p, alpha()),
          ],
        };
      }
      case 'linregt':
        return { rows: testRows(linRegTTest(L('x', 'X list'), L('y', 'Y list'), tail()), alpha()) };
      case 'zint':
        return { rows: intervalRows(zInterval(L('x', 'List'), N('sigma', 'σ'), c()), c()) };
      case 'tint':
        return { rows: intervalRows(tInterval(L('x', 'List'), c()), c()) };
      case 'tint2':
        return { rows: intervalRows(tInterval2(L('x', 'List 1'), L('y', 'List 2'), c(), pooled()), c()) };
      case 'propint':
        return { rows: intervalRows(propInterval(N('x', 'x'), N('n', 'n'), c()), c()) };
      case 'propint2':
        return { rows: intervalRows(propInterval2(N('x1', 'x1'), N('n1', 'n1'), N('x2', 'x2'), N('n2', 'n2'), c()), c()) };
      case 'histogram': {
        const bins = histogramBins(L('x', 'List'), optional('width', 'Bin width'), optional('start', 'First bin'));
        return {
          rows: bins.map((b) => ({ label: `${fmt(b.lo)} to ${fmt(b.hi)}`, value: String(b.count) })),
          data: { plot: { kind: 'histogram', bins } },
        };
      }
      case 'boxplot': {
        const box = boxPlot(L('x', 'List'));
        return {
          rows: [
            { label: 'min', value: fmt(box.min) },
            { label: 'Q1', value: fmt(box.q1) },
            { label: 'median', value: fmt(box.median) },
            { label: 'Q3', value: fmt(box.q3) },
            { label: 'max', value: fmt(box.max) },
            { label: 'whiskers', value: `${fmt(box.lowWhisker)} to ${fmt(box.highWhisker)}` },
            { label: 'outliers (1.5 × IQR)', value: box.outliers.length === 0 ? 'none' : box.outliers.map(fmt).join(', ') },
          ],
          data: { plot: { kind: 'box', box } },
        };
      }
    }
  });
}
