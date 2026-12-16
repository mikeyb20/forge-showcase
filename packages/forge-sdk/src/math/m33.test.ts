// M-33 (F-39, AC-159 to AC-163): everything on one typed line. Lists and matrices, the Tools
// panel functions as expressions, comparisons and if(), and calculate() for the Assistant.
// Checked against mathjs (test-only, D-44) where it has the same function (AC-163, NF-13);
// quartiles and regressions use the fixed references of m30.test.ts.

import {
  compare as mjCompare,
  cross as mjCross,
  cumsum as mjCumsum,
  derivative as mjDerivative,
  det as mjDet,
  dot as mjDot,
  evaluate as mjEvaluate,
  inv as mjInv,
  lusolve as mjLusolve,
  max as mjMax,
  mean as mjMean,
  median as mjMedian,
  min as mjMin,
  multiply as mjMultiply,
  norm as mjNorm,
  pow as mjPow,
  prod as mjProd,
  sort as mjSort,
  std as mjStd,
  sum as mjSum,
  transpose as mjTranspose,
  variance as mjVariance,
} from 'mathjs';
import { describe, expect, it } from 'vitest';
import { calculate, calculatorFunctions } from './calculate';
import { COLLECTION_FUNCTIONS } from './collections';
import { compileFunction } from './compile';
import { MAX_STEPS, SPECIAL_FORMS, createMathSession, evaluateLine, evaluateMath, type MathSession } from './evaluate';
import { MATH_FUNCTIONS } from './functions';
import { createScientificState, parseScientific, runScientificLine, serializeScientific } from './history';
import { runCalculus, runMatrixOp, runOneVar, runPolyRoots, runRegression, runSolve, runTwoVar } from './tools';
import type { MathValue } from './values';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function ok(src: string, session?: MathSession): MathValue {
  const r = evaluateMath(src, session ? { session } : {});
  if (!r.ok) throw new Error(`${src}: ${r.error.message}`);
  return r.value;
}

function num(src: string, session?: MathSession): number {
  const v = ok(src, session);
  if (typeof v !== 'number') throw new Error(`${src}: not a real number`);
  return v;
}

function list(src: string, session?: MathSession): number[] {
  const v = ok(src, session);
  if (typeof v !== 'object' || v.kind !== 'list') throw new Error(`${src}: not a list`);
  return v.items.map((x) => {
    if (typeof x !== 'number') throw new Error(`${src}: complex item`);
    return x;
  });
}

function matrix(src: string, session?: MathSession): number[][] {
  const v = ok(src, session);
  if (typeof v !== 'object' || v.kind !== 'matrix') throw new Error(`${src}: not a matrix`);
  return v.rows.map((r) => r.slice());
}

function errorKind(src: string, session?: MathSession): string {
  const r = evaluateMath(src, session ? { session } : {});
  if (r.ok) throw new Error(`${src}: expected an error`);
  return r.error.kind;
}

function expectClose(a: number, b: number, rel = 1e-10): void {
  expect(Math.abs(a - b), `${a} vs ${b}`).toBeLessThanOrEqual(rel * Math.max(1, Math.abs(a), Math.abs(b)));
}

function expectListClose(a: number[], b: number[], rel = 1e-10): void {
  expect(a.length).toBe(b.length);
  a.forEach((v, i) => expectClose(v, b[i]!, rel));
}

function expectMatClose(a: number[][], b: number[][], rel = 1e-9): void {
  expect(a.length).toBe(b.length);
  a.forEach((row, i) => expectListClose(row, b[i]!, rel));
}

function run(session: MathSession, lines: string[]): MathSession {
  let s = session;
  for (const l of lines) {
    const r = evaluateLine(s, l);
    if (!r.result.ok) throw new Error(`${l}: ${r.result.error.message}`);
    s = r.session;
  }
  return s;
}

const lit = (xs: readonly number[]): string => `[${xs.join(', ')}]`;
const matLit = (m: readonly (readonly number[])[]): string => `[${m.map(lit).join(', ')}]`;

describe('AC-159 list and matrix literals', () => {
  it('parse, show, and store in variables', () => {
    expect(list('[1, 2, 3]')).toEqual([1, 2, 3]);
    expect(list('[]')).toEqual([]);
    expect(list('[1+1, 2^3, sqrt(16)]')).toEqual([2, 8, 4]);
    expect(matrix('[[1, 2], [3, 4]]')).toEqual([[1, 2], [3, 4]]);
    const s = run(createMathSession(), ['L = [4, 8, 15, 16, 23, 42]', 'M = [[2, 1], [1, 3]]', 'f(v) = sum(v) / len(v)']);
    expect(num('f(L)', s)).toBe(18);
    expect(num('det(M)', s)).toBe(5);
    const shown = evaluateLine(createMathSession(), '[[1, 2], [3, 4.5]]');
    expect(shown.result.ok && shown.result.value.text).toBe('[[1, 2], [3, 4.5]]');
    const shownList = evaluateLine({ ...createMathSession(), complex: true }, 'roots([1, 0, 1])');
    expect(shownList.result.ok && shownList.result.value.text).toBe('[-i, i]');
  });

  it('index from 1: L[2], M[2], M[2][1]', () => {
    const s = run(createMathSession(), ['L = [10, 20, 30]', 'M = [[1, 2], [3, 4]]']);
    expect(num('L[2]', s)).toBe(20);
    expect(list('M[2]', s)).toEqual([3, 4]);
    expect(num('M[2][1]', s)).toBe(3);
    expect(num('[5, 6, 7][3]')).toBe(7);
    expect(errorKind('L[4]', s)).toBe('Arguments');
    expect(errorKind('L[0]', s)).toBe('Arguments');
    expect(errorKind('L[1.5]', s)).toBe('Arguments');
    expect(errorKind('pi[1]')).toBe('Arguments');
    expect(list('5[1, 2]')).toEqual([5, 10]); // after a number, a bracket multiplies
  });

  it('arithmetic: item by item on lists, linear algebra on matrices; matches mathjs', () => {
    const r = rng(159);
    for (let k = 0; k < 40; k++) {
      const n = 1 + (k % 6);
      const a = Array.from({ length: n }, () => Math.round((r() * 20 - 10) * 10) / 10);
      const b = Array.from({ length: n }, () => Math.round((r() * 20 - 10) * 10) / 10 || 1);
      expectListClose(list(`${lit(a)} + ${lit(b)}`), a.map((x, i) => x + b[i]!));
      expectListClose(list(`${lit(a)} - 2`), a.map((x) => x - 2));
      expectListClose(list(`${lit(a)} * ${lit(b)}`), a.map((x, i) => x * b[i]!));
      expectListClose(list(`3 / ${lit(b)}`), b.map((x) => 3 / x));
      expectListClose(list(`${lit(a)}^2`), a.map((x) => x * x));
      expectListClose(list(`-${lit(a)}`), a.map((x) => -x));
      expectListClose(list(`sin(${lit(a)})`), a.map(Math.sin));
      expectListClose(list(`round(${lit(a)} / 3, 2)`), a.map((x) => Number((x / 3).toFixed(2))), 1e-9);

      const A = Array.from({ length: n }, () => Array.from({ length: n }, () => Math.round((r() * 20 - 10) * 10) / 10));
      const B = Array.from({ length: n }, () => Array.from({ length: n }, () => Math.round((r() * 20 - 10) * 10) / 10));
      expectMatClose(matrix(`${matLit(A)} * ${matLit(B)}`), mjMultiply(A, B) as number[][]);
      expectMatClose(matrix(`${matLit(A)} + ${matLit(B)}`), A.map((row, i) => row.map((v, j) => v + B[i]![j]!)));
      expectMatClose(matrix(`2.5 ${matLit(A)}`), mjMultiply(A, 2.5) as number[][]);
      expectMatClose(matrix(`${matLit(A)}^3`), mjPow(A, 3) as number[][]);
      expectListClose(list(`${matLit(A)} * ${lit(a)}`), mjMultiply(A, a) as number[], 1e-9);
      if (Math.abs(mjDet(A)) > 1e-6) {
        expectMatClose(matrix(`${matLit(A)}^-1`), mjInv(A) as number[][], 1e-7);
      }
    }
  });

  it('errors are named, not thrown', () => {
    expect(errorKind('[1, 2] + [1, 2, 3]')).toBe('Arguments');
    expect(errorKind('[[1, 2], [3]]')).toBe('Arguments');
    expect(errorKind('[[1, 2], 3]')).toBe('Arguments');
    expect(errorKind('[[1, 2], [3, 4]] + [1, 2]')).toBe('Arguments');
    expect(errorKind('[[1, 2, 3], [4, 5, 6]]^2')).toBe('Arguments');
    expect(errorKind('sin([[1]])')).toBe('Arguments');
    expect(errorKind('1 / [[1, 2], [3, 4]]')).toBe('Arguments');
    expect(errorKind('[1, 2')).toBe('Syntax');
    expect(errorKind('[[1, 2], [2, 4]]^-1')).toBe('Domain');
  });

  it('lists and matrices survive the history store', () => {
    let st = createScientificState();
    for (const l of ['L = [1, 2, 3]', 'M = [[1, 2], [3, 4]]', 'M * 2']) st = runScientificLine(st, l);
    const back = parseScientific(serializeScientific(st));
    expect(back.session.vars['L']).toEqual({ kind: 'list', items: [1, 2, 3] });
    expect(back.session.vars['M']).toEqual({ kind: 'matrix', rows: [[1, 2], [3, 4]] });
    expect(back.session.ans).toEqual({ kind: 'matrix', rows: [[2, 4], [6, 8]] });
    // A damaged stored value is dropped, not trusted.
    const bad = JSON.parse(serializeScientific(st)) as { vars: Record<string, unknown> };
    bad.vars['M'] = { kind: 'matrix', rows: [[1, 2], [3]] };
    bad.vars['L'] = { kind: 'list', items: [1, 'x'] };
    const cleaned = parseScientific(JSON.stringify(bad));
    expect(cleaned.session.vars['M']).toBeUndefined();
    expect(cleaned.session.vars['L']).toBeUndefined();
  });
});

describe('AC-160 Tools panel functions on one typed line', () => {
  const xs = [4, 8, 15, 16, 23, 42, 7.5];
  const ys = [1.2, 2.9, 7.1, 7.4, 11.8, 20.6, 3.3];
  const session = run(createMathSession(), [`X = ${lit(xs)}`, `Y = ${lit(ys)}`]);
  const panel = (rows: { label: string; value: string }[], label: string): number => {
    const row = rows.find((r) => r.label === label);
    if (!row) throw new Error(`no row ${label}`);
    return Number(row.value);
  };

  it('statistics match mathjs and the Lists tool', () => {
    expectClose(num('mean(X)', session), mjMean([...xs]));
    expectClose(num('median(X)', session), mjMedian([...xs]));
    expectClose(num('stdev(X)', session), mjStd([...xs]) as unknown as number);
    expectClose(num('stdevp(X)', session), mjStd([...xs], 'uncorrected') as unknown as number);
    expectClose(num('variance(X)', session), mjVariance([...xs]) as unknown as number);
    expect(num('min(X)', session)).toBe(mjMin([...xs]));
    expect(num('max(X)', session)).toBe(mjMax([...xs]));
    expect(num('max(3, 9, 2)')).toBe(9);
    expectClose(num('sum(X)', session), mjSum([...xs]));
    expectClose(num('prod(X)', session), mjProd([...xs]));
    expect(list('sort(X)', session)).toEqual(mjSort([...xs], 'asc'));
    expectListClose(list('cumsum(X)', session), mjCumsum([...xs]) as number[]);
    expect(num('len(X)', session)).toBe(7);
    expect(list('seq(1, 2, 0.25)')).toEqual([1, 1.25, 1.5, 1.75, 2]);
    // Quartiles: calculator method (median of each half), the reference of m30.test.ts.
    expect(num('q1([1, 2, 3, 4, 5, 6, 7, 8, 9])')).toBe(2.5);
    expect(num('q3([1, 2, 3, 4, 5, 6, 7, 8, 9])')).toBe(7.5);

    const tool = runOneVar(xs.join(', '), createMathSession());
    if (!tool.ok) throw new Error(tool.error);
    expectClose(num('mean(X)', session), panel(tool.rows, 'mean x̄'), 1e-11);
    expectClose(num('stdev(X)', session), panel(tool.rows, 'sx (sample)'), 1e-11);
    expectClose(num('q1(X)', session), panel(tool.rows, 'Q1'), 1e-11);

    const two = runTwoVar(xs.join(', '), ys.join(', '), createMathSession());
    if (!two.ok) throw new Error(two.error);
    expectClose(num('corr(X, Y)', session), panel(two.rows, 'r'), 1e-11);
  });

  it('regressions match the Regression tool and the fixed references', () => {
    const lin = list('linreg([1, 2, 3, 4, 5, 6], [2.1, 3.9, 6.2, 7.8, 10.1, 12.2])');
    expectClose(lin[0]!, 2.02, 1e-12);
    expectClose(lin[1]!, -0.02, 1e-9);
    expectClose(lin[2]!, 0.9982106661074999, 1e-12);
    expectListClose(list('regress([1, 2, 3, 4, 5, 6], [2.1, 3.9, 6.2, 7.8, 10.1, 12.2])'), lin);
    const q = list('regress([0, 1, 2, 3, 4, 5], [1.2, 1.9, 5.1, 10.2, 16.8, 26.1], 2)');
    expectListClose(q, [1.0107142857142857, -0.07357142857142857, 1.1357142857142857, 0.9997380423861132], 1e-9);
    expectListClose(list('quadreg([0, 1, 2, 3, 4, 5], [1.2, 1.9, 5.1, 10.2, 16.8, 26.1])'), q);
    expectListClose(list('expreg([1, 2, 3, 4, 5], [3.1, 6.3, 12.2, 24.9, 49.5])'), [1.5580076351752974, 1.9968000587679313, 0.9998924427471853], 1e-10);
    expectListClose(list('powreg([1, 2, 3, 4, 5], [2.0, 5.7, 10.3, 16.1, 22.2])'), [2.0053650333999777, 1.4967207606447848, 0.9999420518795891], 1e-10);
    expectListClose(list('logreg([1, 2, 3, 4, 5], [1.0, 2.4, 3.1, 3.7, 4.2])'), [1.001024272710177, 1.9623801232897131, 0.9988992117491811], 1e-10);

    const tool = runRegression('linear', xs.join(', '), ys.join(', '), createMathSession());
    if (!tool.ok) throw new Error(tool.error);
    const typed = list('linreg(X, Y)', session);
    expectClose(typed[0]!, panel(tool.rows, 'a'), 1e-11);
    expectClose(typed[1]!, panel(tool.rows, 'b'), 1e-11);
    expectClose(typed[2]!, panel(tool.rows, 'r²'), 1e-11);
    expect(errorKind('regress(X, Y, 3)', session)).toBe('Arguments');
  });

  it('matrices match mathjs and the Matrix tool', () => {
    const r = rng(160);
    for (let k = 0; k < 30; k++) {
      const n = 1 + (k % 8);
      const A = Array.from({ length: n }, () => Array.from({ length: n }, () => Math.round((r() * 20 - 10) * 100) / 100));
      const b = Array.from({ length: n }, () => Math.round(r() * 100) / 10);
      const d = mjDet(A);
      expectClose(num(`det(${matLit(A)})`), d, 1e-9);
      expectMatClose(matrix(`transpose(${matLit(A)})`), mjTranspose(A));
      if (Math.abs(d) < 1e-6) continue;
      expectMatClose(matrix(`inv(${matLit(A)})`), mjInv(A) as number[][], 1e-7);
      const theirs = (mjLusolve(A, b) as number[][]).map((row) => row[0]!);
      expectListClose(list(`solve(${matLit(A)}, ${lit(b)})`), theirs, 1e-7);
      expectListClose(list(`linsolve(${matLit(A)}, ${lit(b)})`), theirs, 1e-7);
    }
    expect(matrix('rref([[1, 2, 3], [4, 5, 6]])').map((row) => row.map((v) => Math.round(v * 1e9) / 1e9))).toEqual([
      [1, 0, -1],
      [0, 1, 2],
    ]);
    expect(matrix('identity(3)')).toEqual([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
    expect(list('dim([[1, 2, 3], [4, 5, 6]])')).toEqual([2, 3]);
    const tool = runMatrixOp('det', [['2', '1'], ['1', '3']], [], '', createMathSession());
    if (!tool.ok) throw new Error(tool.error);
    expect(num('det([[2, 1], [1, 3]])')).toBe(panel(tool.rows, 'det A'));
  });

  it('vectors: dot, cross, norm match mathjs', () => {
    const u = [1.5, -2, 3];
    const v = [4, 0.5, -1];
    expectClose(num(`dot(${lit(u)}, ${lit(v)})`), mjDot(u, v));
    expectListClose(list(`cross(${lit(u)}, ${lit(v)})`), mjCross(u, v) as number[]);
    expectClose(num(`norm(${lit(u)})`), mjNorm(u) as number);
  });

  it('solve and roots match the Solver tool', () => {
    expectClose(num('solve(x^2 - 2, x, 1)'), Math.SQRT2, 1e-12);
    expectClose(num('solve(x^2 == 2, x, -1)'), -Math.SQRT2, 1e-12);
    expectListClose(list('solve(sin(x), x, -4, 4)'), [-Math.PI, 0, Math.PI], 1e-9);
    const guess = runSolve('x^3 - x - 1', '1', '', '', createMathSession());
    if (!guess.ok) throw new Error(guess.error);
    expectClose(num('solve(x^3 - x - 1, x, 1)'), Number(guess.rows[0]!.value), 1e-11);
    expect(list('roots([1, -3, 2])')).toEqual([1, 2]);
    const cx = ok('roots([1, 0, 1])');
    expect(cx).toEqual({ kind: 'list', items: [{ kind: 'complex', re: 0, im: -1 }, { kind: 'complex', re: 0, im: 1 }] });
    const tool = runPolyRoots('1, -6, 11, -6', createMathSession());
    if (!tool.ok) throw new Error(tool.error);
    expectListClose(list('roots([1, -6, 11, -6])'), tool.rows.map((r) => Number(r.value)), 1e-11);
    expect(errorKind('solve(x^2 + 1, x, 0)')).toBe('Domain');
    expect(errorKind('solve(x^2, 3, 0)')).toBe('Arguments');
  });

  it('deriv, integral, sum and prod match mathjs and the Calculus tool', () => {
    const cases = ['x^3 - 2x', 'sin(x) * exp(x)', 'ln(x^2 + 1)', 'sqrt(x + 4)', 'atan(x) / (x^2 + 2)'];
    for (const e of cases) {
      for (const at of [-1.5, 0.5, 2]) {
        const theirs = mjDerivative(e.replace('2x', '2*x').replace('ln(', 'log('), 'x').evaluate({ x: at }) as number;
        expectClose(num(`deriv(${e}, x, ${at})`), theirs, 1e-7);
      }
      const tool = runCalculus('derivative', e, '0.5', '', createMathSession());
      if (!tool.ok) throw new Error(tool.error);
      expectClose(num(`deriv(${e}, x, 0.5)`), Number(tool.rows[0]!.value), 1e-10);
    }
    expectClose(num('integral(x^2, x, 0, 3)'), 9, 1e-10);
    expectClose(num('integral(sin(t), t, 0, pi)'), 2, 1e-10);
    expectClose(num('integral(exp(-x^2), x, -5, 5)'), Math.sqrt(Math.PI), 1e-9);
    expect(num('sum(k^2, k, 1, 100)')).toBe(mjEvaluate('sum(map(1:100, f(k) = k^2))') as number);
    expect(num('prod(k, k, 1, 10)')).toBe(3628800);
    expectClose(num('sum(1/k^2, k, 1, 100000)'), mjSum(Array.from({ length: 100000 }, (_, i) => 1 / (i + 1) ** 2)), 1e-12);
    const tool = runCalculus('sum', 'k^2', '1', '100', createMathSession());
    if (!tool.ok) throw new Error(tool.error);
    expect(num('sum(k^2, k, 1, 100)')).toBe(Number(tool.rows[0]!.value));
    // A user function and a session variable inside the body.
    const s = run(createMathSession(), ['g(t) = t^2 + a', 'a = 3']);
    expectClose(num('integral(g(u), u, 0, 1)', s), 1 / 3 + 3, 1e-10);
    expectClose(num('deriv(g(x), x, 2)', s), 4, 1e-8);
    // The variable is local: x outside is untouched.
    const sx = run(createMathSession(), ['x = 100']);
    expect(num('sum(x, x, 1, 4) + x', sx)).toBe(110);
  });
});

describe('AC-161 comparisons, if() and piecewise graphs', () => {
  it('comparisons give 1 or 0 and match mathjs', () => {
    const r = rng(161);
    const ops: [string, (a: number, b: number) => boolean][] = [
      ['<', (a, b) => a < b],
      ['<=', (a, b) => a <= b],
      ['>', (a, b) => a > b],
      ['>=', (a, b) => a >= b],
      ['==', (a, b) => a === b],
      ['!=', (a, b) => a !== b],
    ];
    for (let k = 0; k < 200; k++) {
      const a = Math.round(r() * 10) - 5;
      const b = Math.round(r() * 10) - 5;
      for (const [op, f] of ops) {
        expect(num(`${a} ${op} ${b}`), `${a} ${op} ${b}`).toBe(f(a, b) ? 1 : 0);
        expect(num(`${a} ${op} ${b}`)).toBe(mjEvaluate(`${a} ${op} ${b}`) ? 1 : 0);
      }
      expect(Math.sign(num(`(${a} > ${b}) - (${a} < ${b})`))).toBe(mjCompare(a, b));
    }
    expect(num('1 + 2 < 4')).toBe(1); // below +
    expect(num('2 ≤ 2')).toBe(1);
    expect(num('3 ≠ 3')).toBe(0);
    expect(list('[1, 5, 3] > 2')).toEqual([0, 1, 1]);
    expect(num('[[1, 2]] == [[1, 2]]')).toBe(1);
    expect(num('and(1 < 2, 3 > 4)')).toBe(0);
    expect(num('or(1 < 2, 3 > 4)')).toBe(1);
    expect(num('not(0)')).toBe(1);
    // == is not assignment, and assignment still works.
    const s = run(createMathSession(), ['a = 4']);
    expect(num('a == 4', s)).toBe(1);
    expect(errorKind('a = = 4')).toBe('Syntax');
  });

  it('if() runs only the chosen branch', () => {
    expect(num('if(2 > 1, 10, 20)')).toBe(10);
    expect(num('if(0, 10, 20)')).toBe(20);
    expect(num('if(-4 < 0, sqrt(4), sqrt(-4))')).toBe(2); // the other branch would be a Domain error
    expect(errorKind('if(1, sqrt(-1), 0)')).toBe('Domain');
    const s = run(createMathSession(), ['f(x) = if(x < 0, -x, x^2)', 'fact(n) = if(n <= 1, 1, n fact(n - 1))']);
    expect(num('f(-3)', s)).toBe(3);
    expect(num('f(3)', s)).toBe(9);
    expect(num('fact(10)', s)).toBe(3628800);
    expect(errorKind('if(1, 2)')).toBe('Arguments');
  });

  it('a piecewise function graphs, with a gap where the piece is undefined', () => {
    const f = compileFunction('if(x < 0, -x, x^2)');
    if (!f.ok) throw new Error(f.error.message);
    expect(f.value(-2)).toBe(2);
    expect(f.value(3)).toBe(9);
    const g = compileFunction('(x > 1) * x');
    if (!g.ok) throw new Error(g.error.message);
    expect(g.value(0.5)).toBe(0);
    expect(g.value(2)).toBe(2);
    const h = compileFunction('if(x >= 0, sqrt(x), sqrt(-x))');
    if (!h.ok) throw new Error(h.error.message);
    expect(h.value(-9)).toBe(3);
    const s = run(createMathSession(), ['p(x) = if(x < 0, -x, x^2)']);
    const viaUser = compileFunction('p(x) + 1', { session: s });
    if (!viaUser.ok) throw new Error(viaUser.error.message);
    expect(viaUser.value(-1)).toBe(2);
  });

  it('list functions and sums also graph (through the evaluator)', () => {
    const f = compileFunction('sum(k, k, 1, x)');
    if (!f.ok) throw new Error(f.error.message);
    expect(f.value(4)).toBe(10);
    expect(Number.isNaN(f.value(2.5))).toBe(true);
    const g = compileFunction('mean([x, 1, 2])');
    if (!g.ok) throw new Error(g.error.message);
    expect(g.value(3)).toBe(2);
    const h = compileFunction('deriv(t^3, t, x)');
    if (!h.ok) throw new Error(h.error.message);
    expectClose(h.value(2), 12, 1e-8);
  });
});

describe('AC-162 calculate(expression, options) for the Assistant', () => {
  it('returns plain data', () => {
    expect(calculate('mean([2, 4, 9])')).toEqual({ ok: true, expression: 'mean([2, 4, 9])', text: '5', value: { kind: 'number', value: 5 } });
    const m = calculate('inv([[2, 0], [0, 4]])');
    expect(m.ok && m.value).toEqual({ kind: 'matrix', rows: [[0.5, 0], [0, 0.25]] });
    expect(m.ok && m.text).toBe('[[0.5, 0], [0, 0.25]]');
    const c = calculate('sqrt(-4)', { complex: true });
    expect(c.ok && c.value).toEqual({ kind: 'complex', re: 0, im: 2 });
    expect(c.ok && c.text).toBe('2i');
    const l = calculate('roots([1, -3, 2])');
    expect(l.ok && l.value).toEqual({ kind: 'list', items: [{ kind: 'number', value: 1 }, { kind: 'number', value: 2 }] });
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
  });

  it('runs several lines joined with ";" and keeps the caller session unchanged', () => {
    const r = calculate('r = 3; area(r) = pi r^2; area(r)');
    expect(r.ok && r.value).toEqual({ kind: 'number', value: Math.PI * 9 });
    const session = run(createMathSession(), ['a = 10']);
    const before = JSON.stringify(session);
    const s = calculate('a = a + 1; a * 2', { session });
    expect(s.ok && s.text).toBe('22');
    expect(JSON.stringify(session)).toBe(before);
    expect(calculate('sin(90)', { angle: 'deg' }).ok && calculate('sin(90)', { angle: 'deg' })).toMatchObject({ text: '1' });
  });

  it('errors are named data, never thrown', () => {
    expect(calculate('1/0')).toMatchObject({ ok: false, error: { kind: 'DivideByZero' } });
    expect(calculate('2 +')).toMatchObject({ ok: false, error: { kind: 'Syntax' } });
    expect(calculate('nope(3)')).toMatchObject({ ok: false, error: { kind: 'Undefined' } });
    expect(calculate('a = 1; b +')).toMatchObject({ ok: false, error: { kind: 'Syntax', line: 2 } });
    expect(calculate('')).toMatchObject({ ok: false, error: { kind: 'Syntax' } });
    expect(calculate('f(x) = x')).toMatchObject({ ok: false, error: { kind: 'Syntax' } });
    expect(calculate('1+'.repeat(3000))).toMatchObject({ ok: false, error: { kind: 'Syntax' } });
    expect(calculate(42 as unknown as string)).toMatchObject({ ok: false });
  });

  it('stops with TooLong after the step budget, instead of hanging', () => {
    const t0 = Date.now();
    const r = calculate('sum(sum(k j, k, 1, 1000000), j, 1, 1000000)');
    expect(r).toMatchObject({ ok: false, error: { kind: 'TooLong' } });
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(calculate('sum(k, k, 1, 1000)', { maxSteps: 100 })).toMatchObject({ ok: false, error: { kind: 'TooLong' } });
    expect(calculate('sum(k, k, 1, 1000)', { maxSteps: 100_000 })).toMatchObject({ ok: true, text: '500500' });
    // The budget is shared by all the lines.
    expect(calculate('sum(k, k, 1, 400); sum(k, k, 1, 400)', { maxSteps: 600 })).toMatchObject({ ok: false, error: { kind: 'TooLong', line: 2 } });
    // Asking for more than the cap gets the cap.
    expect(calculate('1', { maxSteps: MAX_STEPS * 10 }).ok).toBe(true);
    const deep = calculate('f(x) = f(x); f(1)');
    expect(deep).toMatchObject({ ok: false, error: { kind: 'TooDeep' } });
  });

  it('lists every function it understands, with usage', () => {
    const names = calculatorFunctions().map((f) => f.name);
    for (const n of [...Object.keys(SPECIAL_FORMS), ...Object.keys(COLLECTION_FUNCTIONS), ...Object.keys(MATH_FUNCTIONS)]) {
      expect(names).toContain(n);
    }
    expect(new Set(names).size).toBe(names.length);
    const sum = calculatorFunctions().find((f) => f.name === 'sum');
    expect(sum?.help).toContain('sum(expression, k, from, to)');
  });

  it('has no way out of the math engine', async () => {
    const { readFileSync } = await import('node:fs');
    const { dirname, join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const here = dirname(fileURLToPath(import.meta.url));
    for (const f of ['calculate.ts', 'collections.ts', 'evaluate.ts']) {
      const src = readFileSync(join(here, f), 'utf8');
      const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
      for (const i of imports) expect(i.startsWith('./'), `${f} imports ${i}`).toBe(true);
      expect(src).not.toMatch(/\bfetch\(|localStorage|require\(|\beval\(|new Function/);
    }
    // A name that is not a math name is an error, not a lookup on the JS global object.
    for (const name of ['constructor', 'toString', '__proto__', 'globalThis', 'process']) {
      expect(calculate(`${name}(1)`).ok).toBe(false);
      expect(calculate(name).ok).toBe(false);
    }
  });
});

describe('AC-163 every new function is in the mathjs cross-check', () => {
  it('names each new function and where it is checked', () => {
    // Functions checked against mathjs above, and those checked against fixed references
    // (mathjs has no equivalent: calculator-method quartiles, regressions, rref, if/and/or/not).
    const mathjs = ['mean', 'median', 'stdev', 'stdevp', 'variance', 'min', 'max', 'sort', 'cumsum', 'det', 'inv',
      'transpose', 'linsolve', 'dot', 'cross', 'norm', 'sum', 'prod', 'deriv', 'integral', 'solve', 'roots',
      'expand', 'simplify', 'diff', // m35.test.ts
      'factor', 'limit', 'taylor', 'partfrac', // m36.test.ts
      'integrate']; // m37.test.ts
    const fixed = ['q1', 'q3', 'len', 'seq', 'corr', 'linreg', 'quadreg', 'expreg', 'powreg', 'logreg', 'regress', 'rref',
      'identity', 'dim', 'if', 'and', 'or', 'not'];
    // m39.test.ts: checked against SciPy reference values.
    const scipy = ['cubicreg', 'quartreg', 'logisticreg', 'sinreg', 'mode', 'percentile', 'iqr', 'skewness', 'kurtosis', 'wmean',
      'freq', 'boxplot', 'ztest', 'ttest', 'ttest2', 'pairedttest', 'propztest', 'propztest2', 'chi2gof', 'chi2test',
      'zinterval', 'tinterval', 'tinterval2', 'propinterval', 'propinterval2', 'anova', 'linregttest',
      'odesolve', // m41.test.ts: closed forms and SciPy solve_ivp
      'tvmfv', 'tvmpv', 'tvmpmt', 'tvmn', 'tvmi', 'npv', 'irr', 'bal', 'sumint', 'sumprn', 'eff', 'nom']; // m43.test.ts: numpy-financial
    fixed.push(...scipy);
    const added = [...Object.keys(COLLECTION_FUNCTIONS), ...Object.keys(SPECIAL_FORMS), 'and', 'or', 'not'];
    for (const n of added) expect([...mathjs, ...fixed], n).toContain(n);
  });
});
