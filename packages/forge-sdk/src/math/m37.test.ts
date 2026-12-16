// M-37 (F-39, AC-180 to AC-185): symbolic integrals. Every antiderivative is differentiated
// numerically and compared with the input at random points, and definite integrals are
// compared with mathjs-evaluated numeric integration (test-only, D-44).

import { evaluate as mjEvaluate } from 'mathjs';
import { describe, expect, it } from 'vitest';
import { calculate } from './calculate';
import { compileFunction } from './compile';

function text(src: string, exact = false, angle: 'rad' | 'deg' = 'rad'): string {
  const r = calculate(src, { exact, angle });
  if (!r.ok) throw new Error(`${src}: ${r.error.kind} ${r.error.message}`);
  return r.text;
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** The answer's slope (central difference) equals mathjs's integrand at 40 random points. */
function derivativeMatches(answer: string, integrand: string, lo: number, hi: number, seed: number): void {
  const F = compileFunction(answer);
  if (!F.ok) throw new Error(`${answer}: ${F.error.message}`);
  const r = rng(seed);
  let checked = 0;
  for (let k = 0; k < 40; k++) {
    const x = lo + (hi - lo) * r();
    const h = 1e-5 * Math.max(1, Math.abs(x));
    const slope = (F.value(x + h) - F.value(x - h)) / (2 * h);
    const want = Number(mjEvaluate(integrand, { x }));
    if (!Number.isFinite(slope) || !Number.isFinite(want)) continue;
    expect(Math.abs(slope - want), `${answer} at ${x}`).toBeLessThanOrEqual(1e-5 * Math.max(1, Math.abs(want)));
    checked++;
  }
  expect(checked, answer).toBeGreaterThan(20);
}

/** Simpson's rule on mathjs values: the reference for definite integrals. */
function simpson(expr: string, a: number, b: number, n = 2000): number {
  const h = (b - a) / n;
  let s = 0;
  for (let k = 0; k <= n; k++) {
    const w = k === 0 || k === n ? 1 : k % 2 === 1 ? 4 : 2;
    s += w * Number(mjEvaluate(expr, { x: a + k * h }));
  }
  return (s * h) / 3;
}

// [ours, mathjs integrand, range lo, hi, expected text]
type Case = [string, string, number, number, string];

const TABLE: Case[] = [
  ['x^2', 'x^2', -3, 3, 'x^3/3'],
  ['3x^2 + 2x + 1', '3x^2 + 2x + 1', -3, 3, 'x^3 + x^2 + x'],
  ['1/x', '1/x', -4, 4, 'ln(abs(x))'],
  ['e^x', 'exp(x)', -3, 3, 'e^x'],
  ['2^x', '2^x', -3, 3, '2^x/ln(2)'],
  ['sin(x)', 'sin(x)', -3, 3, '-cos(x)'],
  ['cos(3x + 1)', 'cos(3x + 1)', -3, 3, 'sin(3x + 1)/3'],
  ['tan(x)', 'tan(x)', -1.4, 1.4, '-ln(abs(cos(x)))'],
  ['1/cos(x)^2', '1/cos(x)^2', -1.4, 1.4, 'tan(x)'],
  ['1/(x^2 + 1)', '1/(x^2 + 1)', -3, 3, 'atan(x)'],
  ['1/sqrt(1 - x^2)', '1/sqrt(1 - x^2)', -0.95, 0.95, 'asin(x)'],
  ['sqrt(x)', 'sqrt(x)', 0.1, 5, '2x^(3/2)/3'],
  ['1/(2x + 1)', '1/(2x + 1)', 0, 5, 'ln(abs(2x + 1))/2'],
  ['e^(2x)', 'exp(2x)', -2, 2, 'e^(2x)/2'],
  ['5', '5', -3, 3, '5x'],
  ['sinh(2x)', 'sinh(2x)', -2, 2, 'cosh(2x)/2'],
  ['sin(x)^2', 'sin(x)^2', -3, 3, 'x/2 - sin(2x)/4'],
];

const SUBSTITUTION: Case[] = [
  ['2x cos(x^2)', '2x cos(x^2)', -2, 2, 'sin(x^2)'],
  ['x e^(x^2)', 'x exp(x^2)', -2, 2, 'e^(x^2)/2'],
  ['cos(x) sin(x)^3', 'cos(x) sin(x)^3', -3, 3, 'sin(x)^4/4'],
  ['ln(x)/x', 'log(x)/x', 0.2, 5, 'ln(x)^2/2'],
  ['x/(x^2 + 1)', 'x/(x^2 + 1)', -3, 3, 'ln(x^2 + 1)/2'],
  ['x sqrt(x^2 + 1)', 'x sqrt(x^2 + 1)', -3, 3, '(x^2 + 1)^(3/2)/3'],
];

const PARTS: Case[] = [
  ['x e^x', 'x exp(x)', -3, 3, 'e^x·x - e^x'],
  ['x^2 sin(x)', 'x^2 sin(x)', -3, 3, '-x^2·cos(x) + 2x·sin(x) + 2cos(x)'],
  ['x ln(x)', 'x log(x)', 0.2, 5, 'x^2·ln(x)/2 - x^2/4'],
  ['ln(x)', 'log(x)', 0.2, 5, 'x·ln(x) - x'],
  ['atan(x)', 'atan(x)', -3, 3, 'x·atan(x) - ln(x^2 + 1)/2'],
  ['x cos(2x)', 'x cos(2x)', -3, 3, 'x·sin(2x)/2 + cos(2x)/4'],
  ['e^x sin(x)', 'exp(x) sin(x)', -3, 3, 'e^x·(-cos(x) + sin(x))/2'],
];

const RATIONAL: Case[] = [
  ['1/(x^2 - 1)', '1/(x^2 - 1)', 1.1, 4, 'ln(abs(x - 1))/2 - ln(abs(x + 1))/2'],
  ['(x^3 + 1)/(x^2 - 1)', '(x^3 + 1)/(x^2 - 1)', 1.1, 4, 'x^2/2 + ln(abs(x - 1))'],
  ['1/(x^2 + 2x + 5)', '1/(x^2 + 2x + 5)', -3, 3, 'atan(x/2 + 1/2)/2'],
  ['(2x + 3)/((x - 1)(x^2 + 1))', '(2x + 3)/((x - 1)(x^2 + 1))', 1.1, 4, '-atan(x)/2 - 5ln(x^2 + 1)/4 + 5ln(abs(x - 1))/2'],
  ['1/(x^2 (x + 1))', '1/(x^2 (x + 1))', 0.2, 4, 'ln(abs(x + 1)) - ln(abs(x)) - 1/x'],
];

function runCases(ac: string, cases: Case[]): void {
  cases.forEach(([ours, theirs, lo, hi, want], k) => {
    it(`${ac} integrate(${ours}, x) = ${want}`, () => {
      const got = text(`integrate(${ours}, x)`);
      expect(got).toBe(want);
      derivativeMatches(got, theirs, lo, hi, 180 + k);
    });
  });
}

describe('AC-180 standard forms', () => runCases('AC-180', TABLE));
describe('AC-181 substitution', () => runCases('AC-181', SUBSTITUTION));
describe('AC-182 integration by parts', () => runCases('AC-182', PARTS));
describe('AC-183 rational functions', () => runCases('AC-183', RATIONAL));

describe('AC-180 details', () => {
  it('AC-180 degree mode scales trig answers', () => {
    expect(text('integrate(sin(x), x)', false, 'deg')).toBe('-180cos(x)/π');
  });
  it('AC-180 integral(expr, x) is the same as integrate', () => {
    expect(text('integral(x^2, x)')).toBe('x^3/3');
  });
  it('AC-180 the answer is valid input again', () => {
    const r = calculate('f(x) = integrate(x^2, x); f(3)');
    expect(r.ok && r.text).toBe('9');
  });
});

describe('AC-184 exact definite integrals', () => {
  const cases: [string, string, number, number, string][] = [
    ['x^2', 'x^2', 0, 1, '1/3'],
    ['sin(x)', 'sin(x)', 0, Math.PI, '2'],
    ['1/x', '1/x', 1, Math.E, '1'],
    ['1/(1 + x^2)', '1/(1 + x^2)', 0, 1, 'π/4'],
    ['sqrt(x)', 'sqrt(x)', 0, 4, '16/3'],
    ['x e^x', 'x exp(x)', 0, 1, '1'],
  ];
  const src = (a: number) => (a === Math.PI ? 'pi' : a === Math.E ? 'e' : String(a));
  for (const [ours, theirs, a, b, want] of cases) {
    it(`AC-184 integral(${ours}, x, ${src(a)}, ${src(b)}) = ${want}`, () => {
      expect(text(`integral(${ours}, x, ${src(a)}, ${src(b)})`, true)).toBe(want);
      const r = calculate(`integral(${ours}, x, ${src(a)}, ${src(b)})`);
      if (!r.ok || r.value.kind !== 'number') throw new Error(ours);
      // Simpson is weaker where the slope is infinite (√x at 0): 1e-5 is enough to tell.
      expect(Math.abs(r.value.value - simpson(theirs, a, b))).toBeLessThan(1e-5);
    });
  }
  it('AC-184 with no antiderivative the answer stays numeric', () => {
    const r = calculate('integral(e^(x^2), x, 0, 1)', { exact: true });
    expect(r.ok && r.text).toBe('1.46265174591');
  });
  it('AC-184 an antiderivative that jumps inside the range is not used', () => {
    // ln|x| from -1 to 1 would give 0; the integral does not exist.
    const r = calculate('integral(1/x, x, -1, 1)', { exact: true });
    expect(r.ok && r.text === '0').toBe(false);
  });
});

describe('AC-185 checked answers and clear failures', () => {
  it('AC-185 no antiderivative: a clear error', () => {
    for (const src of ['integrate(e^(x^2), x)', 'integrate(sin(x)/x, x)', 'integrate(x^x, x)']) {
      const r = calculate(src);
      expect(r.ok, src).toBe(false);
      if (!r.ok) expect(r.error.message).toBe('No antiderivative found; integral(expression, x, from, to) gives a number');
    }
  });
  it('AC-185 random polynomial-times-exponential and trig products agree with the derivative', () => {
    const r = rng(185);
    for (let k = 0; k < 20; k++) {
      const n = 1 + Math.floor(r() * 3);
      const a = 1 + Math.floor(r() * 3);
      const f = ['exp', 'sin', 'cos'][Math.floor(r() * 3)]!;
      const ours = `x^${n} ${f === 'exp' ? `e^(${a}x)` : `${f}(${a}x)`}`;
      const got = text(`integrate(${ours}, x)`);
      derivativeMatches(got, `x^${n} * ${f}(${a}*x)`, -2, 2, 1850 + k);
    }
  });
  it('AC-185 is listed for the Assistant', async () => {
    const { calculatorFunctions } = await import('./calculate');
    expect(calculatorFunctions().map((f) => f.name)).toContain('integrate');
  });
});
