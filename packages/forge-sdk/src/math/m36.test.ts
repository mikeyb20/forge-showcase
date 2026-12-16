// M-36 (F-39, AC-174 to AC-179): factor, exact solve, limits, Taylor polynomials and partial
// fractions. Every new function is checked at random points against mathjs (test-only, D-44)
// or plain numeric evaluation (AC-179), and its text is valid input again.

import { evaluate as mjEvaluate } from 'mathjs';
import { describe, expect, it } from 'vitest';
import { calculate } from './calculate';
import { compileFunction } from './compile';
import { createScientificState, runScientificLine, setScientificExact } from './history';

function run(src: string, exact = false, complex = false) {
  const r = calculate(src, { exact, complex });
  if (!r.ok) throw new Error(`${src}: ${r.error.kind} ${r.error.message}`);
  return r;
}

const text = (src: string, exact = false) => run(src, exact).text;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Our answer text, compiled by our engine, against a reference at 50 random x. */
function agreeAt(ours: string, theirs: (x: number) => number, lo: number, hi: number, seed: number, tol = 1e-8): void {
  const f = compileFunction(ours);
  if (!f.ok) throw new Error(`${ours}: ${f.error.message}`);
  const r = rng(seed);
  let checked = 0;
  for (let k = 0; k < 50; k++) {
    const x = lo + (hi - lo) * r();
    const a = f.value(x);
    const b = theirs(x);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    expect(Math.abs(a - b), `${ours} at ${x}: ${a} vs ${b}`).toBeLessThanOrEqual(tol * Math.max(1, Math.abs(b)));
    checked++;
  }
  expect(checked, ours).toBeGreaterThan(30);
}

const mj = (expr: string) => (x: number) => Number(mjEvaluate(expr, { x }));

/** A random whole-numbered polynomial with known factors, as input text. */
function randomProduct(r: () => number): { input: string; factors: string[] } {
  const factors: string[] = [];
  const n = 2 + Math.floor(r() * 3);
  for (let k = 0; k < n; k++) {
    const c = Math.floor(r() * 9) - 4;
    if (r() < 0.65) {
      const a = 1 + Math.floor(r() * 3);
      factors.push(`(${a}*x + ${c})`);
    } else {
      // x^2 + b x + c with no rational roots (b^2 - 4c < 0).
      const b = Math.floor(r() * 5) - 2;
      const cc = Math.floor((b * b) / 4) + 1 + Math.floor(r() * 4);
      factors.push(`(x^2 + ${b}*x + ${cc})`);
    }
  }
  return { input: `expand(${factors.join('*')})`, factors };
}

describe('AC-174 factor', () => {
  it('AC-174 splits polynomials over the fractions', () => {
    expect(text('factor(x^3 - 6x^2 + 11x - 6)')).toBe('(x - 1)(x - 2)(x - 3)');
    expect(text('factor(x^4 - 1)')).toBe('(x - 1)(x + 1)(x^2 + 1)');
    expect(text('factor(2x^2 - 8)')).toBe('2(x - 2)(x + 2)');
    expect(text('factor(6x^2 + 5x + 1)')).toBe('(2x + 1)(3x + 1)');
    expect(text('factor(x^3 - 3x + 2)')).toBe('(x - 1)^2·(x + 2)');
    expect(text('factor(x^2/2 - 1/2)')).toBe('(x - 1)(x + 1)/2');
  });

  it('AC-174 finds quadratic factors without rational roots (Kronecker)', () => {
    expect(text('factor(x^4 + 4)')).toBe('(x^2 - 2x + 2)(x^2 + 2x + 2)');
    expect(text('factor(x^4 + x^2 + 1)')).toBe('(x^2 - x + 1)(x^2 + x + 1)');
    expect(text('factor(x^5 + x + 1)')).toBe('(x^2 + x + 1)(x^3 - x^2 + 1)');
    expect(text('factor(x^6 - 1)')).toBe('(x - 1)(x + 1)(x^2 - x + 1)(x^2 + x + 1)');
  });

  it('AC-174 returns a polynomial it cannot factor unchanged, never wrongly split (D-65)', () => {
    for (const p of ['x^2 + 1', 'x^2 - 2', 'x^4 + x + 1', 'x^3 - 2', 'x^5 - x - 1', '2x + 3', 'x^4 + 1']) {
      const out = text(`factor(${p})`);
      expect(out, p).toBe(text(`expand(${p})`));
    }
    // More than one variable: left as it is.
    expect(text('factor(x y + x)')).toBe('x·y + x');
  });

  it('AC-174 factors a quotient top and bottom, cancelling common factors', () => {
    expect(text('factor((x^2 - 1)/(x^2 + 2x + 1))')).toBe('(x - 1)/(x + 1)');
  });

  it('AC-174 products of random factors come back split and equal to the input', () => {
    const r = rng(36);
    for (let k = 0; k < 40; k++) {
      const { input } = randomProduct(r);
      const expanded = text(input);
      const out = text(`factor(${expanded})`);
      agreeAt(out, mj(expanded.replace(/·/g, '*').replace(/(\d)([a-z(])/g, '$1*$2').replace(/\)\(/g, ')*(')), -3, 3, k);
      // Every factor printed is of degree ≤ 2 here, so nothing above x^2 inside brackets.
      expect(out, `${expanded} -> ${out}`).not.toMatch(/\([^()]*x\^[3-9][^()]*\)/);
    }
  });
});

describe('AC-175 solve(equation, x)', () => {
  it('AC-175 gives exact roots in Exact mode', () => {
    expect(text('solve(x^2 == 2, x)', true)).toBe('[-√2, √2]');
    expect(text('solve(x^4 - 5x^2 + 6, x)', true)).toBe('[-√3, -√2, √2, √3]');
    expect(text('solve(2x + 3 == 7, x)', true)).toBe('[2]');
    expect(text('solve(1/x == 2, x)', true)).toBe('[1/2]');
    expect(text('solve(x^2 + 2x - 1, x)', true)).toBe('[-√2 - 1, √2 - 1]');
  });

  it('AC-175 gives decimals in Decimal mode and a list value either way', () => {
    const r = run('solve(x^2 == 2, x)');
    expect(r.text).toBe('[-1.41421356237, 1.41421356237]');
    expect(r.value).toEqual({ kind: 'list', items: [{ kind: 'number', value: -Math.SQRT2 }, { kind: 'number', value: Math.SQRT2 }] });
  });

  it('AC-175 drops roots that make a denominator 0', () => {
    expect(text('solve((x^2 - 1)/(x - 1), x)', true)).toBe('[-1]');
  });

  it('AC-175 complex roots only in complex mode', () => {
    expect(text('solve(x^2 + 1, x)')).toBe('[]');
    const c = run('solve(x^2 + 1, x)', false, true);
    expect(c.value).toEqual({
      kind: 'list',
      items: [
        { kind: 'complex', re: 0, im: -1 },
        { kind: 'complex', re: 0, im: 1 },
      ],
    });
  });

  it('AC-175 irreducible cubics and higher get numeric roots', () => {
    expect(run('solve(x^3 - 2, x)').value).toEqual({ kind: 'list', items: [{ kind: 'number', value: expect.closeTo(Math.cbrt(2), 12) }] });
    const r = run('solve(x^7 - x - 1, x)');
    expect(r.value.kind).toBe('list');
    if (r.value.kind === 'list') {
      expect(r.value.items).toHaveLength(1);
      const x = (r.value.items[0] as { value: number }).value;
      expect(Math.abs(x ** 7 - x - 1)).toBeLessThan(1e-9);
    }
  });

  it('AC-175 other equations search -10 to 10; solve(A, b) still solves A·x = b', () => {
    const r = run('solve(sin(x) == 0.5, x)');
    expect(r.value.kind === 'list' && r.value.items.length).toBe(7); // π/6 + 2kπ and 5π/6 + 2kπ
    expect(text('A = [[2, 1], [1, 3]]; b = [3, 5]; solve(A, b)')).toBe('[0.8, 1.4]');
  });

  it('AC-175 every root of random polynomials satisfies the equation', () => {
    const r = rng(175);
    for (let k = 0; k < 30; k++) {
      const { input } = randomProduct(r);
      const p = text(input);
      const res = run(`solve(${p}, x)`, true);
      const f = compileFunction(p);
      if (!f.ok || res.value.kind !== 'list') throw new Error(p);
      for (const it of res.value.items) {
        if (it.kind !== 'number') throw new Error('complex root in real mode');
        expect(Math.abs(f.value(it.value)), `${p} at ${it.value}`).toBeLessThan(1e-7);
      }
    }
  });
});

describe('AC-176 limit', () => {
  it('AC-176 exact limits by substitution and L’Hôpital', () => {
    expect(text('limit(sin(x)/x, x, 0)')).toBe('1');
    expect(text('limit((x^2 - 1)/(x - 1), x, 1)')).toBe('2');
    expect(text('limit((1 - cos(x))/x^2, x, 0)', true)).toBe('1/2');
    expect(text('limit(sin(x)/x^3 - 1/x^2, x, 0)', true)).toBe('-1/6');
    expect(text('limit(x^2 + 1, x, 3)')).toBe('10');
  });

  it('AC-176 at infinity, with inf or ∞', () => {
    expect(text('limit((3x^2 + 1)/(x^2 - 4), x, ∞)')).toBe('3');
    expect(text('limit(e^x, x, -inf)')).toBe('0');
    expect(text('limit(ln(x)/x, x, inf)')).toBe('0');
    const e = run('limit((1 + 1/x)^x, x, inf)');
    expect(e.value).toEqual({ kind: 'number', value: expect.closeTo(Math.E, 12) });
    expect(e.approximate).toBeUndefined();
  });

  it('AC-176 one-sided limits and limits that do not exist', () => {
    expect(text('limit(1/x, x, 0, 1)')).toBe('Infinity');
    expect(text('limit(1/x, x, 0, -1)')).toBe('-Infinity');
    expect(text('limit(x ln(x), x, 0, 1)')).toBe('0');
    expect(text('limit(x^x, x, 0, 1)')).toBe('1');
    for (const bad of ['limit(1/x, x, 0)', 'limit(abs(x)/x, x, 0)', 'limit(sin(1/x), x, 0)']) {
      const r = calculate(bad);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.error.kind).toBe('Domain');
    }
    const side = calculate('limit(x, x, 0, 2)');
    expect(side.ok).toBe(false);
  });

  it('AC-176 a numeric estimate is marked approximate and shown with ≈', () => {
    const r = run('limit(sqrt(x^2 + x) - x, x, inf)');
    expect(r.approximate).toBe(true);
    expect(r.text).toBe('0.5');
    let s = setScientificExact(createScientificState(), true);
    s = runScientificLine(s, 'limit(sqrt(x^2 + x) - x, x, inf)');
    expect(s.history[s.history.length - 1]!.output).toBe('≈ 0.5');
    s = runScientificLine(s, 'limit(sin(x)/x, x, 0)');
    expect(s.history[s.history.length - 1]!.output).toBe('1');
  });

  it('AC-176 limits agree with the function near the point', () => {
    const cases: [string, string, number][] = [
      ['(e^x - 1)/x', '(exp(x) - 1)/x', 0],
      ['(x^3 - 8)/(x - 2)', '(x^3 - 8)/(x - 2)', 2],
      ['tan(x)/x', 'tan(x)/x', 0],
      ['(sqrt(x) - 2)/(x - 4)', '(sqrt(x) - 2)/(x - 4)', 4],
      ['x^2 sin(1/x)', 'x^2 * sin(1/x)', 0],
    ];
    for (const [ours, theirs, a] of cases) {
      const r = run(`limit(${ours}, x, ${a})`);
      const near = Number(mjEvaluate(theirs, { x: a + 1e-6 }));
      if (r.value.kind !== 'number') throw new Error(ours);
      expect(Math.abs(r.value.value - near), ours).toBeLessThan(1e-4);
    }
  });
});

describe('AC-177 taylor', () => {
  it('AC-177 Taylor polynomials', () => {
    expect(text('taylor(e^x, x, 0, 4)')).toBe('x^4/24 + x^3/6 + x^2/2 + x + 1');
    expect(text('taylor(sin(x), x, 0, 5)')).toBe('x^5/120 - x^3/6 + x');
    expect(text('taylor(ln(x), x, 1, 3)')).toBe('(x - 1)^3/3 - (x - 1)^2/2 + x - 1');
    expect(text('taylor(1/(1 - x), x, 0, 3)')).toBe('x^3 + x^2 + x + 1');
  });

  it('AC-177 order limits and undefined points', () => {
    expect(calculate('taylor(e^x, x, 0, 21)').ok).toBe(false);
    expect(calculate('taylor(e^x, x, 0, 1.5)').ok).toBe(false);
    expect(calculate('taylor(ln(x), x, 0, 2)').ok).toBe(false);
  });

  it('AC-177 the polynomial is within C·|x - a|^(n+1) of the function near a', () => {
    const cases: [string, string, number, number][] = [
      ['e^x', 'exp(x)', 0, 6],
      ['cos(x)', 'cos(x)', 0, 6],
      ['sqrt(x)', 'sqrt(x)', 4, 4],
      ['atan(x)', 'atan(x)', 0, 5],
      ['1/(x + 2)', '1/(x + 2)', 1, 5],
    ];
    for (const [ours, theirs, a, n] of cases) {
      const poly = text(`taylor(${ours}, x, ${a}, ${n})`);
      const f = compileFunction(poly);
      if (!f.ok) throw new Error(poly);
      for (const h of [0.1, 0.05, 0.02]) {
        const err = Math.abs(f.value(a + h) - Number(mjEvaluate(theirs, { x: a + h })));
        expect(err, `${poly} at ${a + h}`).toBeLessThan(2 * h ** (n + 1));
      }
    }
  });
});

describe('AC-178 partfrac', () => {
  it('AC-178 partial fractions', () => {
    expect(text('partfrac(1/(x^2 - 1), x)')).toBe('1/(2(x - 1)) - 1/(2(x + 1))');
    expect(text('partfrac((x^3 + 1)/(x^2 - 1), x)')).toBe('x + 1/(x - 1)');
    expect(text('partfrac(1/(x^2 (x + 1)), x)')).toBe('1/(x + 1) - 1/x + 1/x^2');
    expect(text('partfrac((2x + 3)/((x - 1)(x^2 + 1)), x)')).toBe('-(5x + 1)/(2(x^2 + 1)) + 5/(2(x - 1))');
  });

  it('AC-178 needs a quotient of polynomials', () => {
    expect(calculate('partfrac(sin(x)/x, x)').ok).toBe(false);
  });

  it('AC-178 the split equals the input at random points', () => {
    const cases: [string, string][] = [
      ['1/(x^2 - 1)', '1/(x^2 - 1)'],
      ['(x^3 + 1)/(x^2 - 1)', '(x^3 + 1)/(x^2 - 1)'],
      ['(3x + 5)/((x + 1)^2 (x - 2))', '(3*x + 5)/((x + 1)^2 * (x - 2))'],
      ['(x^2 + 1)/(x^3 - x)', '(x^2 + 1)/(x^3 - x)'],
      ['1/(x^4 - 1)', '1/(x^4 - 1)'],
      ['(2x + 3)/((x - 1)(x^2 + 1))', '(2*x + 3)/((x - 1)*(x^2 + 1))'],
    ];
    cases.forEach(([ours, theirs], k) => agreeAt(text(`partfrac(${ours}, x)`), mj(theirs), -5, 5, 178 + k));
  });
});

describe('AC-179 cross-checks and round trips', () => {
  it('AC-179 every symbolic answer is valid input again and equal to the input', () => {
    const cases: [string, string][] = [
      ['factor(x^3 - 6x^2 + 11x - 6)', 'x^3 - 6*x^2 + 11*x - 6'],
      ['factor(x^4 + 4)', 'x^4 + 4'],
      ['factor((x^2 - 1)/(x^2 + 2x + 1))', '(x^2 - 1)/(x^2 + 2*x + 1)'],
      ['partfrac(1/(x^2 - 1), x)', '1/(x^2 - 1)'],
    ];
    cases.forEach(([src, theirs], k) => {
      const out = text(src);
      expect(calculate(`simplify(${out})`).ok, out).toBe(true);
      agreeAt(out, mj(theirs), -4, 4, 179 + k);
    });
  });

  it('AC-179 the new names are listed for the Assistant', async () => {
    const { calculatorFunctions } = await import('./calculate');
    const names = calculatorFunctions().map((f) => f.name);
    for (const n of ['factor', 'limit', 'taylor', 'partfrac', 'solve']) expect(names).toContain(n);
  });

  it('AC-179 a runaway factor or limit stops with TooLong, not a hang', () => {
    const r = calculate('factor(expand((x + 1)^60 (x - 2)^60))', { maxSteps: 20_000 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('TooLong');
  });
});
