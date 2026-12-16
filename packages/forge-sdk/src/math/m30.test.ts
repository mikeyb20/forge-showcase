// M-30 (F-24, AC-101 to AC-107): statistics, matrices, solver, calculus, complex numbers,
// number tools and probability, checked against mathjs (test-only, D-44) wherever mathjs has
// the same function. Where it does not, the expected values are fixed references:
//   - quartiles (calculator method), regressions: worked out with exact rationals in Python 3
//     (fractions.Fraction) or a separate float implementation for the log-linear fits;
//   - normal cdf / inverse normal: Python 3 math.erfc and statistics.NormalDist.inv_cdf;
//   - binomial and Poisson pdf / cdf: exact sums with Python fractions and 40-digit decimals.

import {
  combinations as mjCombinations,
  det as mjDet,
  erf as mjErf,
  evaluate as mjEvaluate,
  gcd as mjGcd,
  inv as mjInv,
  isPrime as mjIsPrime,
  lcm as mjLcm,
  lusolve as mjLusolve,
  mean as mjMean,
  median as mjMedian,
  mod as mjMod,
  multiply as mjMultiply,
  permutations as mjPermutations,
  polynomialRoot as mjPolynomialRoot,
  std as mjStd,
  sum as mjSum,
  transpose as mjTranspose,
  type Complex as MjComplex,
} from 'mathjs';
import { describe, expect, it } from 'vitest';
import { derivativeAt, integrate, productRange, sumRange } from './calculus';
import { compileFunction, type CompiledFn } from './compile';
import { createMathSession, evaluateLine, evaluateMath, formatFor, type MathSession } from './evaluate';
import { formatValue } from './format';
import { det, inverse, matAdd, matMul, matScale, matSub, rref, solveLinear, transpose, type Matrix } from './matrix';
import { formatFactors, formatFraction, gcd, isPrime, lcm, mod, nCr, nPr, primeFactors, toBase, toFraction } from './numtools';
import { binomcdf, binompdf, erf, invnorm, normcdf, normpdf, poissoncdf, poissonpdf } from './prob';
import { regress } from './regress';
import { polyRoots, solveFromGuess, solveInRange } from './solve';
import { oneVarStats, parseList, twoVarStats } from './stats';
import type { MathValue } from './values';
import {
  runCalculus,
  runMatrixOp,
  runNumberFacts,
  runOneVar,
  runPolyRoots,
  runRegression,
  runSolve,
  runTwoVar,
  type ToolResult,
  type ToolRow,
} from './tools';
import {
  SCIENTIFIC_KEYS_MORE,
  clearScientificMemory,
  createScientificState,
  parseScientific,
  runScientificLine,
  serializeScientific,
  setScientificComplex,
} from './history';
import { clearScatter, createGraphState, parseGraph, sendFitToGraph, serializeGraph } from './graphState';

// Seeded generator so a failure can be reproduced.
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function close(a: number, b: number, rel = 1e-10, abs = 1e-13): boolean {
  return Math.abs(a - b) <= rel * Math.max(Math.abs(a), Math.abs(b)) + abs;
}

function expectClose(a: number, b: number, rel = 1e-10, abs = 1e-13): void {
  if (!close(a, b, rel, abs)) throw new Error(`${a} is not close to ${b}`);
}

function fn(src: string, variable = 'x'): CompiledFn {
  const r = compileFunction(src, { variable });
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

function value(src: string, session?: MathSession): MathValue {
  const r = evaluateMath(src, session ? { session } : {});
  if (!r.ok) throw new Error(`${src}: ${r.error.message}`);
  return r.value;
}

const cx = (): MathSession => ({ ...createMathSession(), complex: true });

function partsOf(v: MathValue): [number, number] {
  if (typeof v === 'number') return [v, 0];
  if (v.kind !== 'complex') throw new Error('expected a number');
  return [v.re, v.im];
}

describe('AC-105 complex numbers through rows 1 to 4', () => {
  // Our name → mathjs name (our log is base 10, ln natural).
  const FUNCS: Array<[string, string]> = [
    ['sqrt', 'sqrt'], ['ln', 'log'], ['log', 'log10'], ['exp', 'exp'],
    ['sin', 'sin'], ['cos', 'cos'], ['tan', 'tan'], ['asin', 'asin'], ['acos', 'acos'], ['atan', 'atan'],
    ['sinh', 'sinh'], ['cosh', 'cosh'], ['tanh', 'tanh'], ['asinh', 'asinh'], ['acosh', 'acosh'], ['atanh', 'atanh'],
    ['abs', 'abs'], ['cbrt', 'cbrt'],
  ];

  function theirs(expr: string): [number, number] | null {
    try {
      const v: unknown = mjEvaluate(expr);
      if (typeof v === 'number') return [v, 0];
      const c = v as MjComplex;
      return typeof c.re === 'number' ? [c.re, c.im] : null;
    } catch {
      return null;
    }
  }

  it('agrees with mathjs on 900 generated complex and real-outside-domain arguments', () => {
    const r = rng(105);
    const fails: string[] = [];
    let checked = 0;
    const session = cx();
    for (let k = 0; k < 50; k++) {
      // Mix of complex points, negative reals and reals outside [-1, 1].
      const re = Math.round((r() * 8 - 4) * 100) / 100;
      const im = k % 3 === 0 ? 0 : Math.round((r() * 8 - 4) * 100) / 100;
      const z = im === 0 ? `${re}` : `(${re} ${im < 0 ? '-' : '+'} ${Math.abs(im)}i)`;
      for (const [ours, their] of FUNCS) {
        const t = theirs(`${their}(${z})`);
        const o = evaluateMath(`${ours}(${z})`, { session });
        if (t === null || !Number.isFinite(t[0]) || !Number.isFinite(t[1])) continue;
        if (!o.ok) {
          fails.push(`${ours}(${z}): ${o.error.message}`);
          continue;
        }
        const [a, b] = partsOf(o.value);
        const size = Math.hypot(t[0], t[1]);
        // Same relative tolerance as NF-13, on the size of the value (complex parts can be tiny).
        if (Math.hypot(a - t[0], b - t[1]) > 1e-10 * size + 1e-13) fails.push(`${ours}(${z}) = ${a}+${b}i, mathjs ${t[0]}+${t[1]}i`);
        checked++;
      }
    }
    expect(fails).toEqual([]);
    expect(checked).toBeGreaterThan(850);
  });

  it('arithmetic and powers agree with mathjs', () => {
    const pairs = ['(1+2i)*(3-4i)', '(1+2i)/(3-4i)', '(2+3i)^2', '(2+3i)^(1/2)', 'i^i', '(1+i)^10', '(-8)^(1/3)', '2^(1+i)'];
    const session = cx();
    for (const expr of pairs) {
      const t = mjEvaluate(expr) as MjComplex | number;
      const [tr, ti] = typeof t === 'number' ? [t, 0] : [t.re, t.im];
      const [a, b] = partsOf(value(expr, session));
      expect(Math.hypot(a - tr, b - ti), expr).toBeLessThan(1e-10 * Math.hypot(tr, ti) + 1e-13);
    }
  });

  it('real mode keeps Domain errors; complex mode gives the complex answer', () => {
    expect(evaluateMath('sqrt(-4)').ok).toBe(false);
    expect(evaluateMath('ln(-1)').ok).toBe(false);
    expect(formatValue(value('sqrt(-4)', cx()))).toBe('2i');
    expect(formatValue(value('ln(-1)', cx()))).toBe('3.14159265359i');
    expect(formatValue(value('asin(2)', cx()))).toBe('1.57079632679 - 1.31695789692i');
    // Complex arguments are always allowed, real mode or not.
    expect(formatValue(value('sqrt(2i)'))).toBe('1 + i');
    expect(formatValue(value('sin(i)'))).toBe('1.17520119364i');
  });

  it('polar form in: r∠θ and degrees with °', () => {
    const deg = { ...cx(), angle: 'deg' as const };
    expect(formatValue(value('2∠90', deg))).toBe('2i');
    expect(formatValue(value('2∠90°', cx()))).toBe('2i');
    expect(formatValue(value('1∠pi', cx()))).toBe('-1');
    expect(formatValue(value('polar(2, 30)', deg))).toBe('1.73205080757 + i');
    // ∠ binds tighter than + and looser than *.
    expect(formatValue(value('1 + 2∠90', deg))).toBe('1 + 2i');
    expect(formatValue(value('2*3∠90', deg))).toBe('6i');
    // 90° is the same number in either angle mode.
    expect(value('sin(90°)')).toBe(1);
    expect(value('sin(90°)', { ...createMathSession(), angle: 'deg' })).toBe(1);
  });

  it('polar form out, and re, im, conj, arg', () => {
    const polarDeg: MathSession = { ...cx(), angle: 'deg', complexForm: 'polar' };
    const { result } = evaluateLine(polarDeg, '3+4i');
    expect(result.ok && result.value.text).toBe('5∠53.1301023542°');
    expect(formatFor({ ...cx(), complexForm: 'polar' }, value('-1+0.000001i', cx())).startsWith('1∠3.14159')).toBe(true);
    expect(value('re(3-4i)')).toBe(3);
    expect(value('im(3-4i)')).toBe(-4);
    expect(formatValue(value('conj(3-4i)'))).toBe('3 + 4i');
    expectClose(value('arg(1+i)') as number, Math.PI / 4);
    expect(value('arg(i)', { ...createMathSession(), angle: 'deg' })).toBe(90);
  });

  it('graphs stay real: a complex-only call plots as a gap', () => {
    expect(Number.isNaN(fn('polar(x, 1)')(2))).toBe(true);
    expect(fn('x°')(180)).toBeCloseTo(Math.PI, 12);
  });
});

function exactCombinations(n: number, k: number): bigint {
  let c = 1n;
  for (let i = 1; i <= k; i++) c = (c * BigInt(n - k + i)) / BigInt(i);
  return c;
}

describe('AC-106 number tools', () => {
  it('gcd, lcm, mod, nCr, nPr agree with mathjs on 500 seeded pairs', () => {
    const r = rng(106);
    for (let k = 0; k < 500; k++) {
      const a = Math.floor(r() * 20000) - 10000;
      const b = Math.floor(r() * 2000) - 1000 || 7;
      expect(gcd(a, b), `gcd ${a} ${b}`).toBe(mjGcd(a, b));
      expect(lcm(a, b), `lcm ${a} ${b}`).toBe(Math.abs(mjLcm(a, b)));
      expect(mod(a, b), `mod ${a} ${b}`).toBe(mjMod(a, b));
      const n = Math.floor(r() * 60);
      const kk = Math.floor(r() * (n + 1));
      // mathjs agrees to 1e-14; it can be one off near 2^53 (C(56, 26)), so exactness is
      // checked against BigInt arithmetic instead.
      expectClose(nCr(n, kk), mjCombinations(n, kk), 1e-14, 0);
      const exact = exactCombinations(n, kk);
      if (exact < 2n ** 53n) expect(nCr(n, kk), `nCr ${n} ${kk}`).toBe(Number(exact));
      if (n <= 25) expectClose(nPr(n, kk), mjPermutations(n, kk), 1e-14, 0);
    }
    expectClose(mod(5.5, 2), 1.5);
    expect(value('mod(-7, 3)')).toBe(2);
    expect(value('nCr(52, 5)')).toBe(2598960);
  });

  it('primes and prime factors', () => {
    for (let n = -5; n <= 3000; n++) expect(isPrime(n), `${n}`).toBe(mjIsPrime(n));
    const r = rng(7);
    for (let k = 0; k < 200; k++) {
      const n = Math.floor(r() * 1e9) + 2;
      const f = primeFactors(n)!;
      expect(f.reduce((p, q) => p * q, 1)).toBe(n);
      expect(f.every((q) => isPrime(q))).toBe(true);
    }
    expect(formatFactors(primeFactors(360)!)).toBe('2^3 × 3^2 × 5');
    expect(primeFactors(2 ** 53 - 111)).not.toBeNull();
  });

  it('fractions in and out', () => {
    expect(formatFraction(toFraction(0.75)!)).toBe('3/4');
    expect(formatFraction(toFraction(-1 / 3)!)).toBe('-1/3');
    expect(formatFraction(toFraction(value('1/7 + 2/9') as number)!)).toBe('23/63');
    expect(formatFraction(toFraction(value('0.1 + 0.2') as number)!)).toBe('3/10');
    expect(toFraction(Math.PI)).toBeNull();
    expect(formatFraction(toFraction(5)!)).toBe('5');
  });

  it('bases 2, 8 and 16 in and out', () => {
    expect(value('0xFF')).toBe(255);
    expect(value('0b1011 + 0o17')).toBe(26);
    expect(value('2 * 0x10')).toBe(32);
    expect(toBase(255, 16)).toBe('0xFF');
    expect(toBase(-5, 2)).toBe('-0b101');
    expect(toBase(8, 8)).toBe('0o10');
    expect(toBase(1.5, 2)).toBeNull();
    // "0x" with no digit after it stays 0 times x.
    const s = evaluateLine(createMathSession(), 'x = 3').session;
    expect(value('0x', s)).toBe(0);
  });

  it('random numbers: in range, and never folded into one constant', () => {
    for (let k = 0; k < 200; k++) {
      const v = value('rand()') as number;
      expect(v >= 0 && v < 1).toBe(true);
      const n = value('randInt(1, 6)') as number;
      expect(Number.isInteger(n) && n >= 1 && n <= 6).toBe(true);
    }
    const f = fn('rand() + 0*x');
    const seen = new Set(Array.from({ length: 20 }, () => f(0)));
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe('AC-107 probability', () => {
  it('erf agrees with mathjs', () => {
    for (let x = -4; x <= 4; x += 0.0625) expectClose(erf(x), mjErf(x), 1e-12, 1e-15);
  });

  it('normal pdf and cdf (fixed references)', () => {
    const cdf: Array<[number, number, number, number]> = [
      [0, 0, 1, 0.5],
      [1.96, 0, 1, 0.9750021048517795],
      [-1, 0, 1, 0.15865525393145707],
      [-5, 0, 1, 2.866515718791946e-7],
      [-8, 0, 1, 6.220960574271819e-16],
      [3, 0, 1, 0.9986501019683699],
      [110, 100, 15, 0.7475074624530771],
      [0.5, 1, 2, 0.4012936743170763],
    ];
    for (const [x, m, s, want] of cdf) expectClose(normcdf(x, m, s), want, 1e-12, 0);
    expectClose(normpdf(0), 0.3989422804014327, 1e-14);
    expectClose(normpdf(1), 0.24197072451914337, 1e-14);
    expectClose(normpdf(110, 100, 15), 0.02129653370149015, 1e-14);
    expectClose(value('normcdf(1.96)') as number, 0.9750021048517795, 1e-12);
  });

  it('inverse normal (fixed references)', () => {
    const inv: Array<[number, number, number, number]> = [
      [0.5, 0, 1, 0],
      [0.975, 0, 1, 1.9599639845400536],
      [0.025, 0, 1, -1.9599639845400538],
      [0.001, 0, 1, -3.090232306167813],
      [1e-10, 0, 1, -6.361340902404056],
      [0.9, 100, 15, 119.22327348316901],
      [0.999999, 0, 1, 4.753424308817089],
    ];
    for (const [p, m, s, want] of inv) expectClose(invnorm(p, m, s), want, 1e-12, 1e-14);
    expect(evaluateMath('invnorm(1)').ok).toBe(false);
    expect(evaluateMath('invnorm(0)').ok).toBe(false);
  });

  it('binomial and Poisson (fixed references)', () => {
    const binom: Array<[number, number, number, number, number]> = [
      [10, 0.5, 3, 0.1171875, 0.171875],
      [20, 0.3, 6, 0.19163898275344257, 0.608009812200924],
      [50, 0.1, 0, 0.0051537752073201135, 0.0051537752073201135],
      [100, 0.25, 30, 0.045753807610486724, 0.8962127610439132],
      [5, 0.2, 5, 0.00032, 1],
    ];
    for (const [n, p, k, pdf, cdf] of binom) {
      expectClose(binompdf(n, p, k), pdf, 1e-11);
      expectClose(binomcdf(n, p, k), cdf, 1e-11);
    }
    const pois: Array<[number, number, number, number]> = [
      [3, 2, 0.22404180765538775, 0.42319008112684353],
      [3, 0, 0.049787068367863944, 0.049787068367863944],
      [10, 15, 0.03471806963068412, 0.9512595966960213],
      [0.5, 4, 0.001579506926334983, 0.9998278843700441],
      [100, 90, 0.025038944623028605, 0.1713851193217614],
    ];
    for (const [l, k, pdf, cdf] of pois) {
      expectClose(poissonpdf(l, k), pdf, 1e-11);
      expectClose(poissoncdf(l, k), cdf, 1e-11);
    }
    expectClose(value('binompdf(10, 0.5, 3)') as number, 0.1171875);
  });
});

describe('AC-102 matrices', () => {
  function randomMatrix(r: () => number, rows: number, cols: number): Matrix {
    return Array.from({ length: rows }, () => Array.from({ length: cols }, () => Math.round((r() * 20 - 10) * 100) / 100));
  }
  function expectMatClose(a: Matrix, b: Matrix, rel = 1e-9): void {
    expect(a.length).toBe(b.length);
    const s = Math.max(1, ...b.flat().map(Math.abs));
    a.forEach((row, i) => row.forEach((v, j) => expect(Math.abs(v - b[i]![j]!), `[${i}][${j}]`).toBeLessThan(rel * s)));
  }

  it('agrees with mathjs on 60 seeded matrices up to 10 × 10', () => {
    const r = rng(102);
    for (let k = 0; k < 60; k++) {
      const n = 1 + (k % 10);
      const A = randomMatrix(r, n, n);
      const B = randomMatrix(r, n, n);
      const b = Array.from({ length: n }, () => Math.round(r() * 100) / 10);
      expectMatClose(matAdd(A, B), A.map((row, i) => row.map((v, j) => v + B[i]![j]!)));
      expectMatClose(matSub(A, B), A.map((row, i) => row.map((v, j) => v - B[i]![j]!)));
      expectMatClose(matMul(A, B), mjMultiply(A, B) as Matrix);
      expectMatClose(matScale(A, 2.5), mjMultiply(A, 2.5) as Matrix);
      expectMatClose(transpose(A), mjTranspose(A) as Matrix);
      const d = mjDet(A);
      expect(Math.abs(det(A) - d)).toBeLessThan(1e-9 * Math.max(1, Math.abs(d)));
      expectMatClose(inverse(A), mjInv(A) as Matrix, 1e-7);
      const x = solveLinear(A, b);
      const theirs = (mjLusolve(A, b) as number[][]).map((row) => row[0]!);
      x.forEach((v, i) => expect(Math.abs(v - theirs[i]!)).toBeLessThan(1e-7 * Math.max(1, ...theirs.map(Math.abs))));
    }
  });

  it('non-square multiply and transpose', () => {
    const A = [[1, 2, 3], [4, 5, 6]];
    const B = [[7, 8], [9, 10], [11, 12]];
    expect(matMul(A, B)).toEqual(mjMultiply(A, B));
    expect(transpose(A)).toEqual(mjTranspose(A));
  });

  it('rref (mathjs has none: known reductions and the identity for a full-rank matrix)', () => {
    const near = (a: Matrix, b: Matrix) => a.forEach((row, i) => row.forEach((v, j) => expectClose(v, b[i]![j]!, 1e-12, 1e-12)));
    near(rref([[1, 2, 3], [4, 5, 6], [7, 8, 9]]), [[1, 0, -1], [0, 1, 2], [0, 0, 0]]);
    near(rref([[0, 2, 4], [1, 1, 1]]), [[1, 0, -1], [0, 1, 2]]);
    near(rref([[2, 4, 6, 8]]), [[1, 2, 3, 4]]);
    // Exact zeros below the pivots, so the display shows 0 rather than 1e-17.
    expect(rref([[1, 2, 3], [4, 5, 6], [7, 8, 9]])[2]).toEqual([0, 0, 0]);
    // A random full-rank 6 × 6 reduces to the identity.
    const r = rng(9);
    near(rref(Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => r()))), Array.from({ length: 6 }, (_, i) => Array.from({ length: 6 }, (_, j) => (i === j ? 1 : 0))));
  });

  it('errors: singular, shapes, size', () => {
    expect(() => inverse([[1, 2], [2, 4]])).toThrow(/singular/);
    expect(det([[1, 2], [2, 4]])).toBe(0);
    expect(() => solveLinear([[1, 1], [1, 1]], [1, 2])).toThrow(/no solution/);
    expect(() => solveLinear([[1, 1], [2, 2]], [1, 2])).toThrow(/infinitely many/);
    expect(() => matAdd([[1, 2]], [[1], [2]])).toThrow(/same size/);
    expect(() => matMul([[1, 2]], [[1, 2]])).toThrow(/columns/);
    expect(() => det([[1, 2, 3]])).toThrow(/square/);
    expect(() => det(Array.from({ length: 11 }, () => new Array<number>(11).fill(1)))).toThrow(/10 × 10/);
  });
});

describe('AC-101 lists, statistics and regressions', () => {
  it('one-variable stats agree with mathjs (quartiles: calculator method, fixed references)', () => {
    const r = rng(101);
    for (let k = 0; k < 50; k++) {
      const xs = Array.from({ length: 2 + (k % 40) }, () => Math.round((r() * 200 - 100) * 1000) / 1000);
      const s = oneVarStats(xs);
      expect(s.n).toBe(xs.length);
      expectClose(s.mean, mjMean(xs));
      expectClose(s.sum, mjSum(xs), 1e-12, 1e-9);
      expectClose(s.median, mjMedian(xs));
      expectClose(s.sx, mjStd(xs) as unknown as number);
      expectClose(s.sigmaX, mjStd(xs, 'uncorrected') as unknown as number);
      expect(s.min).toBe(Math.min(...xs));
      expect(s.max).toBe(Math.max(...xs));
    }
    // Calculator quartiles: odd n leaves the median out of both halves.
    const odd = oneVarStats([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect([odd.q1, odd.median, odd.q3]).toEqual([2.5, 5, 7.5]);
    const even = oneVarStats([7, 1, 3, 5, 2, 8, 4, 6]);
    expect([even.q1, even.median, even.q3]).toEqual([2.5, 4.5, 6.5]);
    const one = oneVarStats([4]);
    expect([one.q1, one.q3, one.sigmaX]).toEqual([4, 4, 0]);
    expect(Number.isNaN(one.sx)).toBe(true);
  });

  it('a compensated sum keeps 0.1 × 10000 exact', () => {
    expect(oneVarStats(new Array<number>(10000).fill(0.1)).sum).toBe(1000);
  });

  it('two-variable stats', () => {
    const t = twoVarStats([1, 2, 3, 4, 5], [2, 4, 5, 4, 5]);
    expectClose(t.r, 0.7745966692414834);
    expect(t.sumXY).toBe(66);
    expect(() => twoVarStats([1, 2], [1])).toThrow(/X has 2 values but Y has 1/);
  });

  it('regressions (fixed references)', () => {
    const lin = regress('linear', [1, 2, 3, 4, 5, 6], [2.1, 3.9, 6.2, 7.8, 10.1, 12.2]);
    expectClose(lin.a, 2.02, 1e-12);
    expectClose(lin.b, -0.02, 1e-9);
    expectClose(lin.r2, 0.9982106661074999, 1e-12);
    expect(lin.expression).toBe('2.02*x - 0.02');

    const q = regress('quadratic', [0, 1, 2, 3, 4, 5], [1.2, 1.9, 5.1, 10.2, 16.8, 26.1]);
    expectClose(q.a, 1.0107142857142857, 1e-11);
    expectClose(q.b, -0.07357142857142857, 1e-9);
    expectClose(q.c!, 1.1357142857142857, 1e-11);
    expectClose(q.r2, 0.9997380423861132, 1e-12);

    const e = regress('exponential', [1, 2, 3, 4, 5], [3.1, 6.3, 12.2, 24.9, 49.5]);
    expectClose(e.a, 1.5580076351752974, 1e-11);
    expectClose(e.b, 1.9968000587679313, 1e-11);
    expectClose(e.r2, 0.9998924427471853, 1e-11);

    const p = regress('power', [1, 2, 3, 4, 5], [2.0, 5.7, 10.3, 16.1, 22.2]);
    expectClose(p.a, 2.0053650333999777, 1e-11);
    expectClose(p.b, 1.4967207606447848, 1e-11);
    expectClose(p.r2, 0.9999420518795891, 1e-11);

    const l = regress('logarithmic', [1, 2, 3, 4, 5], [1.0, 2.4, 3.1, 3.7, 4.2]);
    expectClose(l.a, 1.001024272710177, 1e-11);
    expectClose(l.b, 1.9623801232897131, 1e-11);
    expectClose(l.r2, 0.9988992117491811, 1e-11);

    // Every expression compiles and matches predict(), so it can be sent to the graph.
    for (const fit of [lin, q, e, p, l]) {
      const f = fn(fit.expression);
      for (const x of [1, 2.5, 4]) expectClose(f(x), fit.predict(x), 1e-10);
    }
  });

  it('regression errors', () => {
    expect(() => regress('exponential', [1, 2], [1, -1])).toThrow(/Y value above 0/);
    expect(() => regress('power', [0, 1], [1, 2])).toThrow(/X value above 0/);
    expect(() => regress('linear', [2, 2, 2], [1, 2, 3])).toThrow(/same/);
    expect(() => regress('quadratic', [1, 2], [1, 2])).toThrow(/at least 3/);
  });

  it('lists accept expressions and name the bad item', () => {
    const s = evaluateLine(createMathSession(), 'k = 4').session;
    expect(parseList('1, 2/4; k\n pi', s)).toEqual([1, 0.5, 4, Math.PI]);
    expect(() => parseList('1, 2+, 3', s)).toThrow(/Item 2/);
  });
});

describe('AC-103 solver', () => {
  it('from a guess and across a range', () => {
    expectClose(solveFromGuess(fn('x^2 - 2'), 1), Math.SQRT2, 1e-14);
    expectClose(solveFromGuess(fn('cos(x) - x'), 0), 0.7390851332151607, 1e-14);
    expectClose(solveFromGuess(fn('e^x - 5'), 100), Math.log(5), 1e-12);
    // Newton's slope is zero at the guess: the bracket search still finds it.
    expectClose(solveFromGuess(fn('x^3 - 8'), 0), 2, 1e-12);
    expect(() => solveFromGuess(fn('x^2 + 1'), 0)).toThrow(/No solution/);
    const r = solveInRange(fn('sin(x)'), -1, 10);
    expect(r.length).toBe(4);
    r.forEach((x, k) => expectClose(x, k * Math.PI, 1e-12, 1e-12));
  });

  it('polynomial roots agree with mathjs up to cubic', () => {
    const r = rng(103);
    for (let k = 0; k < 100; k++) {
      const c = [1 + Math.round(r() * 5), Math.round(r() * 20 - 10), Math.round(r() * 20 - 10), Math.round(r() * 20 - 10)];
      const ours = polyRoots(c).map(partsOf);
      // mathjs takes the constant first.
      const theirs = (mjPolynomialRoot(c[3]!, c[2]!, c[1]!, c[0]!) as Array<number | MjComplex>).map((v) =>
        typeof v === 'number' ? ([v, 0] as [number, number]) : ([v.re, v.im] as [number, number]),
      );
      expect(ours.length).toBe(3);
      for (const [tr, ti] of theirs) {
        const best = Math.min(...ours.map(([a, b]) => Math.hypot(a - tr, b - ti)));
        expect(best, `${c.join(',')}: ${tr}+${ti}i`).toBeLessThan(1e-7 * Math.max(1, Math.hypot(tr, ti)));
      }
    }
  });

  it('degree 4 to 6, complex roots, zero roots, residuals', () => {
    // (x−1)(x−2)(x−3)(x−4)(x−5)(x−6)
    const six = polyRoots([1, -21, 175, -735, 1624, -1764, 720]);
    expect(six.every((v) => typeof v === 'number')).toBe(true);
    (six as number[]).forEach((v, k) => expectClose(v, k + 1, 1e-9));
    // x⁴ + 1: four complex roots on the unit circle at 45°.
    const four = polyRoots([1, 0, 0, 0, 1]).map(partsOf);
    for (const [a, b] of four) {
      expectClose(Math.abs(a), Math.SQRT1_2, 1e-12);
      expectClose(Math.abs(b), Math.SQRT1_2, 1e-12);
    }
    expect(polyRoots([1, -1, 0, 0])).toEqual([0, 0, 1]);
    expect(polyRoots([0, 2, -4])).toEqual([2]);
    expect(formatValue(polyRoots([1, 0, 4])[0]!)).toBe('-2i');
    // Seeded degree 5 and 6: every root makes the polynomial about 0.
    const r = rng(6);
    for (let k = 0; k < 50; k++) {
      const c = Array.from({ length: 6 + (k % 2) }, () => Math.round(r() * 20 - 10));
      c[0] = c[0] || 1;
      for (const root of polyRoots(c)) {
        const [zr, zi] = partsOf(root);
        let [pr, pi] = [0, 0];
        for (const ci of c) [pr, pi] = [pr * zr - pi * zi + ci, pr * zi + pi * zr];
        const size = c.reduce((s, ci, i) => s + Math.abs(ci) * Math.hypot(zr, zi) ** (c.length - 1 - i), 0);
        expect(Math.hypot(pr, pi), c.join(',')).toBeLessThanOrEqual(1e-9 * size);
      }
    }
    expect(() => polyRoots([1, 0, 0, 0, 0, 0, 0, 1])).toThrow(/Degree 6/);
    expect(() => polyRoots([0, 0, 3])).toThrow(/degree 1/);
  });
});

describe('AC-104 calculus', () => {
  it('derivative agrees with mathjs symbolic derivative', () => {
    const cases: Array<[string, string]> = [
      ['x^3 - 2x', 'x^3 - 2*x'],
      ['sin(x)*e^x', 'sin(x)*exp(x)'],
      ['ln(x)/x', 'log(x)/x'],
      ['sqrt(x^2+1)', 'sqrt(x^2+1)'],
    ];
    const r = rng(104);
    for (const [ours, theirs] of cases) {
      const f = fn(ours);
      const node = mjEvaluate(`derivative("${theirs}", "x")`) as { evaluate: (s: { x: number }) => number };
      for (let k = 0; k < 10; k++) {
        const x = 0.5 + r() * 3;
        expectClose(derivativeAt(f, x), node.evaluate({ x }), 1e-8, 1e-9);
      }
    }
    expect(() => derivativeAt(fn('ln(x)'), -1)).toThrow(/undefined/);
  });

  it('definite integrals against antiderivatives evaluated by mathjs', () => {
    const cases: Array<[string, string, number, number]> = [
      ['x^2', 'b^3/3 - a^3/3', 0, 3],
      ['sin(x)', '-cos(b) + cos(a)', 0, 3.141592653589793],
      ['e^(-x^2)', 'sqrt(pi)/2 * (erf(b) - erf(a))', -2, 2],
      ['1/x', 'log(b) - log(a)', 1, 10],
    ];
    for (const [ours, anti, a, b] of cases) {
      expectClose(integrate(fn(ours), a, b), mjEvaluate(anti, { a, b }) as number, 1e-9, 1e-12);
    }
    expectClose(integrate(fn('x'), 2, 0), -2, 1e-12);
  });

  it('sum and product over a range agree with mathjs', () => {
    const k = (src: string) => fn(src, 'k');
    expect(sumRange(k('k^2'), 1, 100)).toBe(338350);
    expectClose(sumRange(k('1/k^2'), 1, 100000), mjSum(Array.from({ length: 100000 }, (_, i) => 1 / (i + 1) ** 2)), 1e-13);
    expect(productRange(k('k'), 1, 10)).toBe(3628800);
    expect(sumRange(k('k'), 5, 4)).toBe(0);
    expect(productRange(k('k'), 5, 4)).toBe(1);
    expect(() => sumRange(k('k'), 0.5, 3)).toThrow(/whole numbers/);
    expect(() => sumRange(k('k'), 0, 2e6)).toThrow(/1000000/);
    expect(() => productRange(k('k'), 1, 200)).toThrow(/too large/);
  });
});

describe('Tools panel functions (shared by web and phone)', () => {
  const s = createMathSession();
  const row = (r: ToolResult<unknown>, label: string) => (r.ok ? r.rows.find((x) => x.label === label)?.value : r.error);

  it('statistics and regression rows', () => {
    const one = runOneVar('1, 2, 3, 4, 5, 6, 7, 8, 9', s);
    expect(row(one, 'Q1')).toBe('2.5');
    expect(row(one, 'median')).toBe('5');
    const fit = runRegression('linear', '1,2,3,4,5,6', '2.1, 3.9, 6.2, 7.8, 10.1, 12.2', s);
    expect(row(fit, 'y =')).toBe('2.02*x - 0.02');
    expect(fit.ok && fit.data?.xs.length).toBe(6);
    expect(runTwoVar('1,2', '1', s)).toEqual({ ok: false, error: 'Wrong arguments: X has 2 values but Y has 1' });
  });

  it('matrix rows', () => {
    const A = [['1', '2'], ['3', '4']];
    const B = [['5', ''], ['6', '']];
    expect(row(runMatrixOp('det', A, B, '', s), 'det A')).toBe('-2');
    expect(row(runMatrixOp('solve', A, B, '', s), 'x2')).toBe('4.5');
    expect(row(runMatrixOp('inverse', A, B, '', s), 'row 1')).toBe('-2   1');
    expect(row(runMatrixOp('scale', A, B, '2pi', s), 'row 1')).toBe('6.28318530718   12.5663706144');
    const bad = runMatrixOp('det', [['1', 'x+']], B, '', s);
    expect(bad.ok).toBe(false);
  });

  it('solver, polynomial, calculus and number rows', () => {
    expect(row(runSolve('x^2 = 2', '1', '', '', s), 'x')).toBe('1.41421356237');
    expect(runSolve('sin(x)', '', '-1', '7', s).ok && (runSolve('sin(x)', '', '-1', '7', s) as { rows: ToolRow[] }).rows.length).toBe(3);
    const roots = runPolyRoots('1, 0, 1', s);
    expect(roots.ok && roots.rows.map((r) => r.value)).toEqual(['-i', 'i']);
    expect(row(runCalculus('integral', 'x^2', '0', '3', s), '∫ from 0 to 3')).toBe('9');
    expect(row(runCalculus('sum', 'k', '1', '100', s), 'Σ k = 1 to 100')).toBe('5050');
    expect(row(runCalculus('derivative', 'x^3', '2', '', s), 'f′(2)')).toBe('12');
    const facts = runNumberFacts('360', s);
    expect(row(facts, 'hex')).toBe('0x168');
    expect(row(facts, 'prime factors')).toBe('2^3 × 3^2 × 5');
    expect(row(runNumberFacts('0.75', s), 'fraction')).toBe('3/4');
    expect(row(runNumberFacts('97', s), 'prime factors')).toBe('97 is prime');
  });

  it('complex settings are stored and kept by Clear memory', () => {
    let st = setScientificComplex(createScientificState(), true, 'polar');
    st = runScientificLine(st, 'sqrt(-4)');
    expect(st.history[0]!.output).toBe('2∠1.57079632679');
    expect(st.history[0]!.value).toBe('(2∠1.57079632679)');
    const back = parseScientific(serializeScientific(st));
    expect(back.session.complex).toBe(true);
    expect(back.session.complexForm).toBe('polar');
    expect(clearScientificMemory(back).session.complex).toBe(true);
    expect(SCIENTIFIC_KEYS_MORE.length % 6).toBe(0);
  });

  it('a fit goes to the graph with its points', () => {
    const g = sendFitToGraph(createGraphState(), '2*x + 1', [1, 2, 3], [3, 5, 7]);
    expect(g.kind).toBe('function');
    expect(g.entries[0]!.text).toBe('2*x + 1');
    expect(g.scatter).toEqual({ xs: [1, 2, 3], ys: [3, 5, 7] });
    expect(g.window.xMin).toBeCloseTo(0.8);
    expect(g.window.yMax).toBeCloseTo(7.4);
    const back = parseGraph(serializeGraph(g));
    expect(back.scatter).toEqual(g.scatter);
    expect(clearScatter(back).scatter).toBeUndefined();
    expect(parseGraph(JSON.stringify({ v: 1, scatter: { xs: [1], ys: ['a'] } })).scatter).toBeUndefined();
  });
});
